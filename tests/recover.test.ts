// A rebase that stops halfway in records/ must clear itself without losing a commit or a file (the 2026-12
// incident: an untracked file at a path a replayed commit adds stopped the pick, then its abort, and nothing
// published for two days).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import * as doctor from "../src/lib/doctor.ts"
import * as git from "../src/lib/git.ts"
import * as hook from "../src/lib/hook.ts"
import * as records from "../src/lib/records.ts"
import * as sharing from "../src/lib/sharing.ts"
import { commitAll, makeOps, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()

afterEach(() => {
  sharing.testHooks.failAbort = false
  delete process.env.GIT_AUTHOR_DATE
})

const EVIDENCE = `workstreams/${records.localDate()}-ops-map/evidence/coverage.txt`

const run = (args: string[], cwd: string) => git.run(args, cwd)
const tip = async (rec: string) => (await run(["rev-parse", "refs/heads/records"], rec)).stdout.trim()

async function onOrigin(origin: string, path: string): Promise<boolean> {
  const r = await git.run(["ls-tree", "-r", "--name-only", "records"], origin, { check: false })
  return r.stdout.split("\n").includes(path)
}

/** An ops repo whose records branch is published to a bare origin, and a teammate's push on top of it. */
async function published() {
  const origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  const root = await makeOps(tmp.dir)
  await commitAll(root, "init")
  await run(["remote", "add", "origin", origin], root)
  await run(["push", "-q", "origin", "main"], root)
  await sharing.push(root)
  // A teammate publishes something, so the next push has to rebase.
  const other = join(tmp.dir, "teammate")
  await run(["clone", "-q", "--branch", "records", origin, other], tmp.dir)
  write(join(other, "NOTES.md"), "from a teammate\n")
  await commitAll(other, "teammate")
  await run(["push", "-q", "origin", "HEAD:records"], other)
  const rec = records.recordsDir(root)
  return { origin, root, rec }
}

/** Two local commits: a shared workstream, then the evidence file the incident tripped on. */
async function localWork(root: string) {
  await records.create(root, "workstream", "ops-map", "Ops map")
  await sharing.autosave(root)
  write(join(root, "records", EVIDENCE), "coverage 31a7acd\n")
  await sharing.autosave(root)
}

const fetchOrigin = (rec: string) =>
  run(["fetch", "-q", "origin", "+refs/heads/records:refs/remotes/origin/records"], rec)

/**
 * The incident: a rebase onto origin stops at the pick that adds EVIDENCE, because an untracked copy of it
 * (identical) appeared while the rebase ran. Its abort then fails on the same file.
 */
async function stuck(root: string, rec: string, opts: { old?: boolean } = {}) {
  await localWork(root)
  await fetchOrigin(rec)
  const plant = `test -f ${EVIDENCE} || { mkdir -p $(dirname ${EVIDENCE}) && printf 'coverage 31a7acd\\n' > ${EVIDENCE}; }`
  const r = await git.run(["rebase", "--exec", plant, "origin/records"], rec, { check: false })
  expect(r.code).not.toBe(0)
  expect(await git.inProgress(rec)).toBe("rebase")
  // The old code's abort: it fails and leaves the rebase in place.
  expect((await git.run(["rebase", "--abort"], rec, { check: false })).code).not.toBe(0)
  expect(await git.inProgress(rec)).toBe("rebase")
  if (opts.old !== false) await age(rec)
}

/** Make the rebase look older than ten minutes. */
async function age(rec: string) {
  const when = new Date(Date.now() - 20 * 60_000)
  const dir = resolve(rec, (await run(["rev-parse", "--git-path", "rebase-merge"], rec)).stdout.trim())
  for (const name of readdirSync(dir)) utimesSync(join(dir, name), when, when)
  utimesSync(dir, when, when)
}

test("stuck rebase from an untracked collision is cleared by push", async () => {
  const { origin, root, rec } = await published()
  await stuck(root, rec)
  expect(await sharing.mountState(root)).toBe("interrupted")
  const result = await sharing.push(root)
  expect(result.notes.join("\n")).toContain("cleared a stuck rebase in records/")
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(await git.inProgress(rec)).toBeNull()
  expect(await onOrigin(origin, EVIDENCE)).toBe(true)
  expect(await onOrigin(origin, "NOTES.md")).toBe(true)
  expect(sharing.readPushState(root)?.lastSuccessAt).toBeTruthy()
})

test("recover keeps uncommitted edits", async () => {
  const { root, rec } = await published()
  await stuck(root, rec)
  const plan = join(rec, "workstreams", `${records.localDate()}-ops-map`, "plan.md")
  const edited = `${readFileSync(plan, "utf-8")}\nAn edit made after the rebase stopped.\n`
  writeFileSync(plan, edited)
  write(join(rec, "workstreams", `${records.localDate()}-ops-map`, "notes.md"), "not committed yet\n")
  const note = await sharing.recover(root)
  expect(note).toContain("your uncommitted files are saved in")
  expect(readFileSync(plan, "utf-8")).toBe(edited)
  expect(readFileSync(join(rec, "workstreams", `${records.localDate()}-ops-map`, "notes.md"), "utf-8")).toBe(
    "not committed yet\n",
  )
  expect(readFileSync(join(rec, EVIDENCE), "utf-8")).toBe("coverage 31a7acd\n")
  // The copies stay in the rescue folder.
  const [saved] = readdirSync(sharing.rescueRoot(root))
  expect(readFileSync(join(sharing.rescueRoot(root), saved ?? "", EVIDENCE), "utf-8")).toBe(
    "coverage 31a7acd\n",
  )
})

test("recover keeps every local commit", async () => {
  const { root, rec } = await published()
  await stuck(root, rec)
  const before = await tip(rec)
  await sharing.recover(root)
  expect(await tip(rec)).toBe(before)
  expect((await run(["rev-parse", "HEAD"], rec)).stdout.trim()).toBe(before)
  expect((await run(["rev-parse", "--abbrev-ref", "HEAD"], rec)).stdout.trim()).toBe("records")
})

test("abort failing falls back to switch --force", async () => {
  const { root, rec } = await published()
  await stuck(root, rec)
  const before = await tip(rec)
  sharing.testHooks.failAbort = true
  const note = await sharing.recover(root)
  expect(note).toContain("its abort failed")
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(await git.inProgress(rec)).toBeNull()
  expect(await tip(rec)).toBe(before)
  expect((await git.status(rec)).map((e) => e.path)).toEqual([])
})

test("a young rebase is left alone", async () => {
  const { root, rec } = await published()
  await stuck(root, rec, { old: false })
  const head = (await run(["rev-parse", "HEAD"], rec)).stdout.trim()
  expect(await sharing.recover(root)).toBeNull()
  expect(await git.inProgress(rec)).toBe("rebase")
  expect((await run(["rev-parse", "HEAD"], rec)).stdout.trim()).toBe(head)
  expect(existsSync(sharing.rescueRoot(root))).toBe(false)
  // A person can still force it.
  expect(await sharing.recover(root, { force: true })).toContain("cleared a stuck rebase")
})

test("pre-rebase collision check", async () => {
  const { root, rec } = await published()
  // A local commit adds the file and a later one removes it; the file is then written again, untracked. The
  // pick that adds it would stop on it.
  await localWork(root)
  await run(["rm", "-q", "--", EVIDENCE], rec)
  await run(["commit", "-q", "--no-verify", "-m", "drop evidence"], rec)
  write(join(rec, EVIDENCE), "coverage 31a7acd\n")
  const result = await sharing.pull(root)
  expect(result.conflict).toBeUndefined()
  expect(await git.inProgress(rec)).toBeNull()
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(existsSync(join(rec, "NOTES.md"))).toBe(true)
  // The untracked file is back where it was.
  expect(readFileSync(join(rec, EVIDENCE), "utf-8")).toBe("coverage 31a7acd\n")
  expect((await git.status(rec)).map((e) => e.path)).toEqual([EVIDENCE])
})

test("mountState says interrupted, and doctor --fix clears it", async () => {
  const { root, rec } = await published()
  await stuck(root, rec, { old: false })
  expect(await sharing.mountState(root)).toBe("interrupted")
  const plain = await doctor.run(root)
  const mount = plain.checks.find((c) => c.section === "records" && c.id === "mount")
  expect(mount?.state).toBe("fail")
  expect(mount?.message).toContain("stuck in a rebase")
  const fixed = await doctor.run(root, { fix: true })
  expect(fixed.fixed.join("\n")).toContain("cleared a stuck rebase")
  expect(await sharing.mountState(root)).toBe("mounted")
  // A real other branch is someone's checkout: left alone, with the branch's own name in the hint.
  await run(["switch", "-q", "-c", "elsewhere"], rec)
  const other = (await doctor.run(root, { fix: true })).checks.find((c) => c.id === "mount")
  expect(other?.message).toContain("another branch")
  expect(other?.fix).toBe("git -C records switch records")
})

test("stale warning", async () => {
  const { root } = await published()
  // Shared work committed two hours ago that never published.
  process.env.GIT_AUTHOR_DATE = new Date(Date.now() - 2 * 3_600_000).toISOString()
  await localWork(root)
  delete process.env.GIT_AUTHOR_DATE
  expect(await sharing.ahead(root)).toBeGreaterThan(0)
  const old = new Date(Date.now() - 3 * 3_600_000).toISOString()
  writeFileSync(
    sharing.pushStateFile(root),
    JSON.stringify({ at: old, lastSuccessAt: old, error: "auth failed" }),
  )
  const stale = await sharing.staleness(root)
  expect(stale?.reason).toBe("auth failed")
  const brief = await hook.brief(root)
  expect(brief.split("\n")[1]).toMatch(/^records have not published since .*: auth failed$/)
  const check = (await doctor.run(root)).checks.find((c) => c.id === "stale")
  expect(check?.state).toBe("fail")
  // Once it has published: quiet.
  await sharing.push(root)
  expect(await sharing.staleness(root)).toBeNull()
})

test("stale warning names a stuck rebase as the reason", async () => {
  const { root, rec } = await published()
  process.env.GIT_AUTHOR_DATE = new Date(Date.now() - 2 * 3_600_000).toISOString()
  await stuck(root, rec, { old: false })
  delete process.env.GIT_AUTHOR_DATE
  const old = new Date(Date.now() - 3 * 3_600_000).toISOString()
  writeFileSync(sharing.pushStateFile(root), JSON.stringify({ at: old, lastSuccessAt: old }))
  const stale = await sharing.staleness(root)
  expect(stale?.reason).toContain("a rebase is stuck in records/")
})
