import { expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Ops, writeOpsYaml } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as policy from "../src/lib/policy.ts"
import * as records from "../src/lib/records.ts"
import * as sharing from "../src/lib/sharing.ts"
import { commitAll, makeOps, useTmp, write } from "./helpers.ts"

// Many git commands per test, two clones each: slow on Windows.
setDefaultTimeout(60_000)

const tmp = useTmp()

async function published(origin: string): Promise<string[]> {
  const r = await git.run(["ls-tree", "-r", "--name-only", "records"], origin, { check: false })
  return r.stdout.split("\n").filter(Boolean)
}

/** An ops repo (team mode) whose main branch is pushed to a bare origin. */
async function teamRepo() {
  const origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  const root = await makeOps(tmp.dir, { mode: "team" })
  await commitAll(root, "init")
  await git.run(["remote", "add", "origin", origin], root)
  await git.run(["push", "-q", "origin", "main"], root)
  return { origin, root }
}

async function cloneOps(origin: string, name: string, handle: string) {
  const dir = join(tmp.dir, name)
  await git.run(["clone", "-q", origin, dir], tmp.dir)
  write(join(dir, "config.local.yaml"), `me:\n  handle: ${handle}\n`)
  return dir
}

test("a new ops repo has records/ mounted on its own branch; solo records start shared, team ones private", async () => {
  const solo = await makeOps(tmp.dir, { name: "solo" })
  expect(await sharing.mountState(solo)).toBe("mounted")
  expect(sharing.branchLayout(new Ops(solo))).toBe(true)
  await records.create(solo, "investigation", "disk-full", "Disk full")
  expect(records.find(solo, "disk-full").shared).toBe(true)
  const team = await makeOps(tmp.dir, { name: "team", mode: "team" })
  await records.create(team, "investigation", "disk-full", "Disk full")
  expect(records.find(team, "disk-full").shared).toBe(false)
  write(join(team, "config.local.yaml"), "records:\n  share_new: true\n")
  await records.create(team, "workstream", "nas-move", "NAS move")
  expect(records.find(team, "nas-move").shared).toBe(true)
  // main never sees records/
  expect((await git.status(team)).map((e) => e.path)).not.toContain("records/")
})

test("sessions are NN-<author>-<angle>, numbered after the highest", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk full")
  const r = records.find(root, "disk-full")
  const s2 = await records.addSession(root, r, "Logs", "Sam Doe")
  expect(s2.split(/[\\/]/).pop()).toBe("02-sam-doe-logs.md")
  rmSync(join(r.dir, "sessions", "01-test-start.md"))
  expect(records.nextSessionNumber(r)).toBe(3)
  expect(records.handleOf("Zoë O'Neil")).toBe("zoe-o-neil")
  expect(r.authors().toSorted()).toEqual(["sam-doe", "test"])
})

test("when git cannot say who you are (a sandboxed shell), records use the last name it gave here", async () => {
  const root = await makeOps(tmp.dir)
  expect(await records.me(root)).toBe("test")
  const saved = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = join(tmp.dir, "unreadable")
  try {
    expect(await records.me(root)).toBe("test")
    expect(records.meSync(root)).toBe("test")
    rmSync(join(root, ".cache", "me"))
    expect(await records.me(root)).toBe("unknown")
  } finally {
    process.env.GIT_CONFIG_GLOBAL = saved
  }
})

test("push publishes shared records only; private ones stay local; a teammate pulls them", async () => {
  const { origin, root } = await teamRepo()
  write(join(root, "config.local.yaml"), "me:\n  handle: ana\n")
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  await records.create(root, "investigation", "secret-plan", "Private musing")
  expect(records.find(root, "secret-plan").shared).toBe(false)

  const pend = await sharing.pending(root)
  expect(pend.base).toBeNull()

  const first = await sharing.push(root)
  expect(first.published.toSorted()).toEqual([
    "README.md",
    "investigations/2026-11-14-disk-full".replace("2026-11-14", records.localDate()),
  ])
  expect(first.private).toEqual([`investigations/${records.localDate()}-secret-plan`])
  const files = await published(origin)
  expect(files.some((f) => f.includes("disk-full/investigation.md"))).toBe(true)
  expect(files.some((f) => f.includes("secret-plan"))).toBe(false)
  // the private record is still committed locally, ahead of origin
  expect(await sharing.ahead(root)).toBe(1)
  expect(existsSync(join(root, "records", "investigations", `${records.localDate()}-secret-plan`))).toBe(true)
  // nothing new: nothing published
  expect((await sharing.push(root)).published).toEqual([])

  // A teammate clones, mounts, adds a session to the shared record and a new record, and publishes.
  const bo = await cloneOps(origin, "bo", "bo")
  expect(await sharing.mountState(bo)).toBe("missing")
  expect(await sharing.mount(bo)).toContain("origin/records")
  const shared = records.find(bo, "disk-full")
  expect(() => records.find(bo, "secret-plan")).toThrow()
  await records.addSession(bo, shared, "check logs")
  await records.create(bo, "workstream", "log-rotation", "Rotate logs", { share: true })
  const second = await sharing.push(bo)
  expect(second.published.length).toBe(2)

  // Ana pulls: the teammate's session and record arrive; her private record is still there, unpublished.
  const pulled = await sharing.pull(root)
  expect(pulled.changed).toBe(true)
  expect(records.find(root, "log-rotation").authors()).toEqual(["bo"])
  expect(records.find(root, "disk-full").authors().toSorted()).toEqual(["ana", "bo"])
  expect(records.find(root, "secret-plan").shared).toBe(false)
  expect(await sharing.ahead(root)).toBe(1)

  // Sharing it publishes it on the next push.
  sharing.share(records.find(root, "secret-plan"))
  const third = await sharing.push(root)
  expect(third.published).toEqual([`investigations/${records.localDate()}-secret-plan`])
  expect(await sharing.ahead(root)).toBe(0)
  expect((await published(origin)).some((f) => f.includes("secret-plan"))).toBe(true)
})

test("naming a private record to push is refused; a published one cannot go private", async () => {
  const { root } = await teamRepo()
  await records.create(root, "investigation", "quiet-one", "Quiet")
  await sharing.autosave(root)
  expect(sharing.push(root, { only: ["quiet-one"] })).rejects.toThrow("private")
  await records.create(root, "investigation", "loud-one", "Loud", { share: true })
  await sharing.push(root)
  const r = records.find(root, "loud-one")
  writeFileSync(r.main, readFileSync(r.main, "utf-8").replace("share: true", "share: false"))
  const again = await sharing.push(root)
  expect(again.published).toEqual([r.key])
  expect(again.notes.join(" ")).toContain("already published")
})

test("a conflict on a shared main file stops the push and leaves no rebase behind", async () => {
  const { origin, root } = await teamRepo()
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  await sharing.push(root)
  const bo = await cloneOps(origin, "bo", "bo")
  await sharing.mount(bo)
  const mine = records.find(root, "disk-full")
  const theirs = records.find(bo, "disk-full")
  writeFileSync(mine.main, readFileSync(mine.main, "utf-8").replace("Just opened.", "It is the backup job."))
  writeFileSync(
    theirs.main,
    readFileSync(theirs.main, "utf-8").replace("Just opened.", "It is the log files."),
  )
  expect((await sharing.push(bo)).published).toEqual([theirs.key])
  const result = await sharing.push(root)
  expect(result.conflict).toEqual([`${mine.key}/investigation.md`])
  expect(await git.inProgress(join(root, "records"))).toBeNull()
  expect(sharing.readPushState(root)?.conflict).toEqual([`${mine.key}/investigation.md`])
})

test("no remote: push says so and changes nothing", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk full")
  expect((await sharing.push(root)).notes).toEqual(["no remote: records stay on this machine"])
})

test("guard rails: a plain push from records/ is refused; another person's session file asks", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk full")
  const r = records.find(root, "disk-full")
  const ctx = new policy.Context(root)
  const rec = join(root, "records")
  expect(policy.evaluate(ctx, "bash", { command: "git push origin records" }, rec).rule).toBe(
    "records-raw-push",
  )
  expect(policy.evaluate(ctx, "bash", { command: `git -C ${rec} push` }, root).decision).toBe("deny")
  expect(policy.evaluate(ctx, "bash", { command: "git push origin main" }, root).rule).toBe("git-push")
  const theirs = await records.addSession(root, r, "logs", "bo")
  const mine = r.sessions()[0] as string
  expect(policy.evaluate(ctx, "edit", { filePath: theirs }, root).rule).toBe("foreign-session")
  expect(policy.evaluate(ctx, "edit", { filePath: mine }, root).decision).toBe("allow")
})

test("migrate moves records off main with their history and mounts them", async () => {
  const root = await makeOps(tmp.dir)
  // Make it look like a 0.3 ops repo: records tracked on main, no records branch.
  await git.run(["worktree", "remove", "--force", "records"], root)
  await git.run(["branch", "-D", "records"], root)
  const cfg = new Ops(root)
  const { records: _layout, ...rest } = cfg.ops
  writeOpsYaml(root, rest)
  writeFileSync(
    join(root, ".gitignore"),
    readFileSync(join(root, ".gitignore"), "utf-8").replace("/records/\n", ""),
  )
  write(
    join(root, "records", "investigations", "2026-01-02-old-one", "investigation.md"),
    "---\ntitle: Old\nstatus: open\ndate: 2026-01-02\n---\n# Old\n",
  )
  await commitAll(root, "0.3 layout")
  write(
    join(root, "records", "investigations", "2026-01-02-old-one", "sessions", "01-start.md"),
    "---\nsession: 1\n---\n",
  )
  await commitAll(root, "a session")
  expect(sharing.branchLayout(new Ops(root))).toBe(false)
  expect(sharing.mount(root)).rejects.toThrow("migrate")

  const out = await sharing.migrate(root)
  expect(out.join(" ")).toContain("records/")
  expect(sharing.branchLayout(new Ops(root))).toBe(true)
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(records.find(root, "old-one").sessions()).toHaveLength(1)
  expect((await git.status(root)).length).toBe(0)
  expect((await git.run(["ls-files", "records"], root)).stdout.trim()).toBe("")
  const history = (await git.run(["log", "--format=%s", "records", "--"], root)).stdout
  if (out.join(" ").includes("subtree")) expect(history).toContain("a session")
  await expect(sharing.migrate(root)).resolves.toEqual(["records are already on their own branch"])
})

test("migrate saves uncommitted record files first, and still refuses other changes", async () => {
  const root = await makeOps(tmp.dir)
  await git.run(["worktree", "remove", "--force", "records"], root)
  await git.run(["branch", "-D", "records"], root)
  const cfg = new Ops(root)
  const { records: _layout, ...rest } = cfg.ops
  writeOpsYaml(root, rest)
  writeFileSync(
    join(root, ".gitignore"),
    readFileSync(join(root, ".gitignore"), "utf-8").replace("/records/\n", ""),
  )
  write(
    join(root, "records", "investigations", "2026-01-02-old-one", "investigation.md"),
    "---\ntitle: Old\nstatus: open\ndate: 2026-01-02\n---\n# Old\n",
  )
  await commitAll(root, "0.3 layout")
  // The agent's own session file, written this turn and not saved yet.
  write(
    join(root, "records", "investigations", "2026-01-02-old-one", "sessions", "01-test-start.md"),
    "---\nsession: 1\nauthor: test\n---\n## Hand-off\n\nOnly on this machine: none\n",
  )
  writeFileSync(join(root, "repos.yaml"), "repos: {}\n# not a record\n")
  await expect(sharing.migrate(root)).rejects.toThrow("repos.yaml")
  await git.run(["checkout", "--", "repos.yaml"], root)

  const out = await sharing.migrate(root)
  expect(out.join(" ")).toContain("records/")
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(records.find(root, "old-one").sessions()).toHaveLength(1)
  expect((await git.status(root)).length).toBe(0)
})

test("unitOf groups paths the way publishing does", () => {
  expect(sharing.unitOf("investigations/2026-01-01-x/sessions/01-a.md")).toBe("investigations/2026-01-01-x")
  expect(sharing.unitOf("reports/2026-01-01-trip/report.mdx")).toBe("reports/2026-01-01-trip")
  expect(sharing.unitOf("signals/2026-11/abc.jsonl")).toBe("signals/2026-11")
  expect(sharing.unitOf(".github/workflows/site.yml")).toBe(".github")
  expect(sharing.unitOf("README.md")).toBe("README.md")
})

test("push holds back a shared report that does not build, and publishes the one that does", async () => {
  const { origin, root } = await teamRepo()
  const day = records.localDate()
  const report = (slug: string, body: string) =>
    write(
      join(root, "records", "reports", `${day}-${slug}`, "report.mdx"),
      `---\ntitle: ${slug}\nstatus: open\ndate: ${day}\nshare: true\nform: free\n---\n\n${body}\n`,
    )
  report("fine", "# Fine\n\nIt builds.")
  report("broken", "# Broken\n\nAn unclosed {expression")
  const result = await sharing.push(root)
  expect(result.published).toContain(`reports/${day}-fine`)
  expect(result.published).not.toContain(`reports/${day}-broken`)
  expect(result.notes.some((n) => n.startsWith(`held back reports/${day}-broken: it does not build`))).toBe(
    true,
  )
  const files = await published(origin)
  expect(files.some((f) => f.includes("-broken/"))).toBe(false)
}, 120_000)

const lastCommit = async (rec: string) =>
  (await git.run(["show", "--name-status", "--format=%s", "HEAD"], rec)).stdout.trim().split("\n")

test("autosave never commits a dot-folder (but .github), node_modules or an ignored path", async () => {
  const root = await makeOps(tmp.dir)
  const rec = join(root, "records")
  await sharing.autosave(root)
  write(join(rec, ".cache", "report", "compiled", "a.json"), "{}")
  write(join(rec, "node_modules", "x", "index.js"), "x")
  write(join(rec, ".github", "workflows", "pages.yml"), "on: push\n")
  write(join(rec, "digests", ".gitkeep"), "")
  write(join(rec, "digests", "build.log"), "noise")
  write(join(rec, ".gitignore"), "*.log\n")
  // The ignore rule above is not committed yet: build.log is still skipped, by the rules on disk.
  const report = { saved: [] as string[] }
  expect(await sharing.autosave(root, report)).toEqual([])
  expect(report.saved.toSorted()).toEqual([".github", ".gitignore", "digests"])
  const files = (await git.run(["ls-files"], rec)).stdout
  expect(files).toContain(".github/workflows/pages.yml")
  expect(files).toContain("digests/.gitkeep")
  expect(files).not.toContain(".cache")
  expect(files).not.toContain("node_modules")
  expect(files).not.toContain("build.log")
  expect(sharing.isMachineState(".cache/x.json")).toBe(true)
  expect(sharing.isMachineState(".gitignore")).toBe(false)
  expect(sharing.isMachineState(".github/workflows/x.yml")).toBe(false)
})

test("autosave stages a deleted file without failing, also one whose deletion is already staged", async () => {
  const root = await makeOps(tmp.dir)
  const rec = join(root, "records")
  write(join(rec, "digests", ".gitkeep"), "")
  write(join(rec, "digests", "keep.md"), "k\n")
  write(join(rec, "notes", "a.md"), "a\n")
  await sharing.autosave(root)
  rmSync(join(rec, "digests", ".gitkeep"))
  await git.run(["rm", "-q", "--", "notes/a.md"], rec)
  const report = { saved: [] as string[] }
  expect(await sharing.autosave(root, report)).toEqual([])
  expect(report.saved.toSorted()).toEqual(["digests", "notes"])
  const shown = await lastCommit(rec)
  expect(shown).toContain("D\tdigests/.gitkeep")
  expect(shown).toContain("D\tnotes/a.md")
  expect((await git.status(rec)).length).toBe(0)
})

test("autosave stops tracking an ignored dot-folder an older autosave committed, keeping the files", async () => {
  const root = await makeOps(tmp.dir)
  const rec = join(root, "records")
  write(join(rec, ".cache", "report", "compiled", "a.json"), "{}")
  write(join(rec, ".github", "workflows", "pages.yml"), "on: push\n")
  await git.run(["add", "-f", "--", ".cache", ".github"], rec)
  await git.run(["commit", "-q", "--no-verify", "-m", "records: .cache, 2026-11-25-digest"], rec)
  write(join(rec, ".gitignore"), ".cache/\n.github/\n")
  const report = { saved: [] as string[] }
  const notes = await sharing.autosave(root, report)
  expect(notes.join("\n")).toContain("stopped tracking .cache")
  expect(report.saved).toEqual([".gitignore"])
  const files = (await git.run(["ls-files"], rec)).stdout
  expect(files).not.toContain(".cache")
  expect(files).toContain(".github/workflows/pages.yml")
  expect(existsSync(join(rec, ".cache", "report", "compiled", "a.json"))).toBe(true)
  const log = (await git.run(["log", "--format=%s", "-2"], rec)).stdout
  expect(log).toContain("records: stop tracking .cache (ignored machine state; the files stay on disk)")
  expect(await sharing.autosave(root)).toEqual([])
})
