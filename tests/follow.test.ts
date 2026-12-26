import { beforeEach, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tryOps } from "../src/lib/config.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as follow from "../src/lib/follow.ts"
import * as git from "../src/lib/git.ts"
import * as hook from "../src/lib/hook.ts"
import { TEMPLATE, commitAll, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
const CLI = join(TEMPLATE, "src", "cli.ts")
/** The ops repo under test: a clone of `origin`. */
let ops = ""
/** A teammate's checkout, pushing to origin. */
let mate = ""
let origin = ""

beforeEach(async () => {
  mate = await makeOps(tmp.dir, { name: "teammate" })
  await commitAll(mate, "init")
  origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  await git.run(["remote", "add", "origin", origin], mate)
  await git.run(["push", "-q", "-u", "origin", "main"], mate)
  ops = join(tmp.dir, "ops")
  await git.run(["clone", "-q", origin, ops], tmp.dir)
})

const head = async (repo: string, ref = "HEAD") => (await git.run(["rev-parse", ref], repo)).stdout.trim()

async function merged(file = "skill.md", branch = "main") {
  write(join(mate, file), `merged ${Math.random()}\n`)
  await commitAll(mate, `teammate ${file}`)
  await git.run(["push", "-q", "origin", `HEAD:${branch}`], mate)
}

const pull = () => follow.pull(ops, tryOps(ops))

test("follows origin's default branch unless ops.follow says otherwise", async () => {
  expect(await follow.followBranch(ops, tryOps(ops))).toBe("main")
  writeFileSync(join(ops, "config.local.yaml"), "ops:\n  follow: my-feature\n")
  expect(await follow.followBranch(ops, tryOps(ops))).toBe("my-feature")
})

test("clean and behind: fast-forwards, untracked files untouched; the note is told once", async () => {
  expect((await pull()).outcome).toBe("up-to-date")
  await merged()
  await merged("other.md")
  write(join(ops, "notes-of-mine.txt"), "mine\n")
  const r = await pull()
  expect(r.outcome).toBe("pulled")
  expect(r.behind).toBe(2)
  expect(await head(ops)).toBe(await head(mate))
  expect(r.message).toContain(`moved to ${r.head.slice(0, 8)} (2 commits)`)
  expect(r.message).toContain("restart the agent")
  expect(readFileSync(join(ops, "notes-of-mine.txt"), "utf-8")).toBe("mine\n")
  expect(follow.noteFor(ops, r)).toBe(r.message)
  expect(follow.noteFor(ops, r)).toBeNull()
  expect((await pull()).outcome).toBe("up-to-date")
  expect(follow.noteFor(ops, await pull())).toBeNull()
})

test("on another branch than ops.follow: nothing, and the note at most once a day", async () => {
  await git.run(["switch", "-q", "-c", "try-it"], ops)
  await merged()
  const before = await head(ops)
  const r = await pull()
  expect(r.outcome).toBe("other-branch")
  expect(r.message).toContain("on try-it, ops.follow is main: not pulling")
  expect(await head(ops)).toBe(before)
  const now = new Date()
  expect(follow.noteFor(ops, r, now)).toBe(r.message)
  expect(follow.noteFor(ops, r, now)).toBeNull()
  expect(follow.noteFor(ops, r, new Date(now.getTime() + 86_400_000))).toBe(r.message)
  // Following the feature branch: it pulls that one.
  await git.run(["push", "-q", "origin", "try-it"], ops)
  writeFileSync(join(ops, "config.local.yaml"), "ops:\n  follow: try-it\n")
  await merged("feature.md", "try-it")
  expect((await pull()).outcome).toBe("pulled")
  expect(existsSync(join(ops, "feature.md"))).toBe(true)
})

test("a modified tracked file or a merge in progress: nothing pulled", async () => {
  await merged()
  const before = await head(ops)
  writeFileSync(join(ops, "config.yaml"), `${readFileSync(join(ops, "config.yaml"), "utf-8")}# mine\n`)
  const r = await pull()
  expect(r.outcome).toBe("local-changes")
  expect(r.message).toContain("config.yaml")
  expect(await head(ops)).toBe(before)
  expect(readFileSync(join(ops, "config.yaml"), "utf-8")).toContain("# mine")
  await git.run(["checkout", "--", "config.yaml"], ops)
  writeFileSync(join((await git.gitDir(ops)) as string, "MERGE_HEAD"), `${before}\n`)
  expect((await pull()).message).toContain("a merge is in progress")
})

test("diverged: reported with how to resolve, never merged", async () => {
  await merged()
  write(join(ops, "local.md"), "local\n")
  await commitAll(ops, "local work")
  const before = await head(ops)
  const r = await pull()
  expect(r.outcome).toBe("diverged")
  expect([r.ahead, r.behind]).toEqual([1, 1])
  expect(r.message).toContain("git rebase origin/main")
  expect(await head(ops)).toBe(before)
  expect(follow.noteFor(ops, r)).toBe(r.message)
  expect(follow.noteFor(ops, r)).toBeNull()
})

test("session start starts a pull every time, apart from starts within seconds of each other", async () => {
  expect(follow.THROTTLE_MS).toBeLessThanOrEqual(60_000)
  expect(follow.due(ops)).toBe(true)
  expect(follow.due(ops)).toBe(false)
  expect(follow.due(ops, Date.now() + follow.THROTTLE_MS + 1000)).toBe(true)
  const fresh = await makeOps(tmp.dir, { name: "fresh" })
  await hook.handle("session-start", { session_id: "s1", harness: "opencode" }, fresh)
  expect(existsSync(join(fresh, ".cache", "ops-pull.stamp"))).toBe(true)
  expect(follow.due(fresh)).toBe(false)
})

test("wh ops pull: exit codes, --json, and --quiet leaves one note", async () => {
  const wh = async (...args: string[]) => {
    const proc = Bun.spawn(["bun", CLI, "ops", "pull", ...args], {
      env: { ...process.env, WHEELHOUSE_ROOT: ops },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return { out, code }
  }
  expect(await wh()).toEqual({ out: "the ops repo is up to date with origin/main\n", code: 0 })
  expect((await wh("extra")).code).toBe(2)
  await merged()
  const j = await wh("--json")
  expect(j.code).toBe(0)
  expect(JSON.parse(j.out)).toMatchObject({ outcome: "pulled", follow: "main", branch: "main", behind: 1 })
  await git.run(["switch", "-q", "-c", "elsewhere"], ops)
  expect(await wh("--quiet")).toEqual({ out: "", code: 1 })
  expect(await wh("--quiet")).toEqual({ out: "", code: 1 })
  const notes = hook.popNotes(ops)
  expect(notes).toHaveLength(1)
  expect(notes[0]).toContain("on elsewhere, ops.follow is main")
})

test("doctor --online compares with origin/<ops.follow>", async () => {
  const fresh = async () => (await doctor.run(ops, { online: true })).checks.find((c) => c.id === "fresh")
  expect((await fresh())?.state).toBe("ok")
  await merged()
  let c = await fresh()
  expect(c?.state).toBe("warn")
  expect(c?.message).toContain("1 commit(s) behind origin/main")
  expect(c?.fix).toContain("ops.follow")
  expect(c?.fix).toContain("wh ops pull")
  await git.run(["switch", "-q", "-c", "try-it"], ops)
  c = await fresh()
  expect(c?.state).toBe("info")
  expect(c?.message).toContain("on try-it, ops.follow is main (1 commit(s) of origin/main not here)")
  writeFileSync(join(ops, "config.local.yaml"), "ops:\n  follow: no-such-branch\n")
  expect((await fresh())?.message).toContain("could not check the ops repo against origin/no-such-branch")
}, 60_000)
