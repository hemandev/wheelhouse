import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as clones from "../src/lib/clones.ts"
import { Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as worktrees from "../src/lib/worktrees.ts"
import { makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(90_000)

const tmp = useTmp()
const VARS = ["WHEELHOUSE_SANDBOX", "WHEELHOUSE_CLONE_URL"]
const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
let root = ""
let seed = ""
let served = ""
let cfg: Ops
const shas = { a: "", old: "", head: "" }

const g = async (dir: string, ...args: string[]) => (await git.run(args, dir)).stdout.trim()

async function commit(file: string, text: string, message: string, when: string): Promise<string> {
  write(join(seed, file), text)
  await git.run(["add", "-A"], seed)
  await git.run(["commit", "-q", "--no-verify", "-m", message], seed, {
    env: { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  })
  return g(seed, "rev-parse", "HEAD")
}

beforeEach(async () => {
  // What the proxy serves as acme/demo: a bare repo that allows partial clones and fetches by SHA.
  served = join(tmp.dir, "relay", "github", "acme", "demo.git")
  await git.run(["init", "-q", "--bare", "-b", "main", served], tmp.dir)
  await git.run(["config", "uploadpack.allowFilter", "true"], served)
  await git.run(["config", "uploadpack.allowAnySHA1InWant", "true"], served)
  seed = await makeRepo(tmp.dir, "seed")
  shas.a = await commit("packages/a/a.ts", "a1\n", "a (#2)", "2026-01-01T00:00:00Z")
  shas.old = await commit("packages/b/b.ts", "b1\n", "b (#3)", "2026-03-01T00:00:00Z")
  shas.head = await commit("packages/a/a.ts", "a2\n", "a again (#4)", "2026-06-01T00:00:00Z")
  await git.run(["push", "-q", served, "HEAD:main", `${shas.old}:refs/heads/release`], seed)
  await git.run(["push", "-q", served, `${shas.old}:refs/pull/7/head`], seed)
  root = await makeOps(tmp.dir, {
    repos:
      "repos:\n  demo:\n    url: https://github.com/acme/demo.git\n    about: Demo\n    size_hint: 2 GB\n",
  })
  cfg = new Ops(root)
  process.env.WHEELHOUSE_SANDBOX = "1"
  // file:///tmp/... on POSIX, file:///D:/... on Windows
  const relay = join(tmp.dir, "relay").replaceAll("\\", "/")
  process.env.WHEELHOUSE_CLONE_URL = `file://${relay.startsWith("/") ? "" : "/"}${relay}/github/{path}.git`
})

afterEach(() => {
  for (const k of VARS)
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
})

test("the clone URL fills the template from the repo's url", () => {
  process.env.WHEELHOUSE_CLONE_URL = "https://relay.example/s/{host}/{path}.git"
  const repo = cfg.repos[0] as (typeof cfg.repos)[number]
  expect(clones.cloneUrl(repo)).toBe("https://relay.example/s/github.com/acme/demo.git")
  expect(clones.urlParts("git@github.com:acme/demo.git")).toEqual({ host: "github.com", path: "acme/demo" })
  expect(clones.urlParts("https://github.com/acme/../x")).toBeNull()
  delete process.env.WHEELHOUSE_CLONE_URL
  expect(clones.cloneUrl(repo)).toBe("https://github.com/acme/demo.git")
})

test("new is a depth 1, blobless, detached clone, with no mirror", async () => {
  const notes: string[] = []
  const w = await worktrees.create(root, cfg, "demo/inv", { notes })
  const dir = join(root, "wt", "demo", "inv")
  expect(w.head).toBe(shas.head)
  expect(w.branch).toBeNull()
  expect(await g(dir, "rev-parse", "--is-shallow-repository")).toBe("true")
  expect(await g(dir, "rev-list", "--count", "HEAD")).toBe("1")
  expect(await g(dir, "config", "remote.origin.promisor")).toBe("true")
  expect(await g(dir, "for-each-ref", "refs/heads", "refs/tags")).toBe("")
  expect(readFileSync(join(dir, "packages/a/a.ts"), "utf-8")).toBe("a2\n")
  expect(notes.join("\n")).toMatch(/cloned demo @ [0-9a-f]{9} \(origin\/main, depth 1, blobless\)/)
  expect(existsSync(worktrees.mirrorDir(cfg.repos[0] as never))).toBe(false)
  expect((await worktrees.list(root, cfg)).map((x) => x.id)).toEqual(["demo/inv"])
})

test("refs: a branch, a full SHA and a pull request; a short SHA and --branch are refused", async () => {
  expect((await worktrees.create(root, cfg, "demo/rel", { ref: "origin/release" })).head).toBe(shas.old)
  expect((await worktrees.create(root, cfg, "demo/sha", { ref: shas.a })).head).toBe(shas.a)
  expect((await worktrees.create(root, cfg, "demo/pr", { pr: 7 })).head).toBe(shas.old)
  await expect(worktrees.create(root, cfg, "demo/short", { ref: shas.a.slice(0, 8) })).rejects.toThrow(
    "short SHA",
  )
  await expect(worktrees.create(root, cfg, "demo/b", { branch: "fix" })).rejects.toThrow("makes no branches")
  await expect(worktrees.create(root, cfg, "demo/nope", { ref: "no-such" })).rejects.toThrow(
    "no branch no-such",
  )
  expect(existsSync(join(root, "wt", "demo", "nope"))).toBe(false)
})

test("--path makes a sparse checkout and names a folder the commit lacks", async () => {
  const notes: string[] = []
  await worktrees.create(root, cfg, "demo/sparse", { paths: ["packages/b", "nowhere"], notes })
  const dir = join(root, "wt", "demo", "sparse")
  expect(existsSync(join(dir, "packages/b/b.ts"))).toBe(true)
  expect(existsSync(join(dir, "packages/a/a.ts"))).toBe(false)
  expect(notes.join("\n")).toContain("--path nowhere is not in this commit")
  await expect(worktrees.create(root, cfg, "demo/bad", { paths: ["../x"] })).rejects.toThrow("bad --path")
})

test("the standing clone is made on request and moves forward while clean", async () => {
  const repo = cfg.repos[0] as never
  expect(await worktrees.standing(root, cfg, repo)).toContain("demo/main: cloned at origin/main")
  expect(await worktrees.standing(root, cfg, repo)).toBe("demo/main: up to date")
  const next = await commit("packages/a/a.ts", "a3\n", "a3 (#5)", "2026-07-01T00:00:00Z")
  await git.run(["push", "-q", served, "HEAD:main"], seed)
  expect(await worktrees.standing(root, cfg, repo)).toContain(`moved to origin/main (${next.slice(0, 9)})`)
  const w = (await worktrees.list(root, cfg)).find((x) => x.id === "demo/main")
  expect(w?.standing).toBe(true)
  expect(w?.head).toBe(next)
})

test("switch moves a clone in place; never the standing one, never with changes", async () => {
  await worktrees.create(root, cfg, "demo/s")
  expect(await clones.switchTo(root, cfg, "demo/s", "pr/7")).toContain(`to ${shas.old.slice(0, 9)} (pr/7)`)
  expect(await clones.switchTo(root, cfg, "demo/s", "main")).toContain("(origin/main)")
  writeFileSync(join(root, "wt", "demo", "s", "packages/a/a.ts"), "changed\n")
  await expect(clones.switchTo(root, cfg, "demo/s", "release")).rejects.toThrow("uncommitted changes")
  await worktrees.standing(root, cfg, cfg.repos[0] as never)
  await expect(clones.switchTo(root, cfg, "demo/main", "release")).rejects.toThrow(
    "follows the default branch",
  )
})

test("deepen brings more history and never shortens; the caps hold", async () => {
  await worktrees.create(root, cfg, "demo/d")
  const dir = join(root, "wt", "demo", "d")
  expect(await clones.deepen(root, cfg, "demo/d", { commits: 2 })).toContain("now has 2 commits")
  expect(await clones.deepen(root, cfg, "demo/d", { commits: 1 })).toContain("already has 2 commits")
  expect(await g(dir, "rev-list", "--count", "HEAD")).toBe("2")
  await expect(clones.deepen(root, cfg, "demo/d", { commits: 6000 })).rejects.toThrow("cap of 5000")
  await expect(clones.deepen(root, cfg, "demo/d", { since: "3y" })).rejects.toThrow("cap of 2 years")
  // size_hint 2 GB: the whole history is refused, and the reason names GitHub's answer.
  await expect(clones.deepen(root, cfg, "demo/d", { all: true })).rejects.toThrow("gh api repos/acme/demo")
  expect(clones.parseSince("2026-02-30")).toBeNull()
  expect(clones.sizeMb("1.5 GB")).toBe(1536)
})

test("log and diff read a clone that holds the range, or name the deepen to run", async () => {
  await worktrees.standing(root, cfg, cfg.repos[0] as never)
  await expect(worktrees.log(cfg, "demo", `${shas.a}..main`)).rejects.toThrow("wh wt deepen demo/main")
  await clones.deepen(root, cfg, "demo/main", { all: false, commits: 3 })
  expect(await worktrees.log(cfg, "demo", `${shas.a}..main`)).toContain("a again (#4)")
  const entries = await worktrees.logEntries(cfg, "demo", `${shas.a}..main`)
  expect(entries.map((e) => e.pr)).toEqual([4, 3])
  expect(await worktrees.diff(cfg, "demo", `${shas.old}..main`, undefined, true)).toContain("1 file changed")
  expect(await worktrees.show(cfg, "demo", "packages/a/a.ts")).toBe("a2\n")
  expect(await worktrees.search(cfg, "demo", "a2")).toContain("packages/a/a.ts:1:a2")
})

test("a sandbox refuses mirrors, pushes and installs; rm removes the clone", async () => {
  const repo = cfg.repos[0] as never
  await expect(worktrees.ensureMirror(repo)).rejects.toThrow("no mirrors in a sandbox")
  expect(await worktrees.sync(root, cfg)).toEqual(["a sandbox keeps no mirrors: nothing to sync"])
  await worktrees.create(root, cfg, "demo/x")
  await expect(worktrees.push(root, cfg, "demo/x")).rejects.toThrow("pushes no code")
  await expect(worktrees.runStep(root, cfg, "demo/x", "install")).rejects.toThrow("installs nothing")
  await worktrees.remove(root, cfg, "demo/x")
  expect(existsSync(join(root, "wt", "demo", "x"))).toBe(false)
  expect(await worktrees.list(root, cfg)).toEqual([])
})

test("outside a sandbox the fast-clone options are refused", async () => {
  delete process.env.WHEELHOUSE_SANDBOX
  await expect(worktrees.create(root, cfg, "demo/y", { paths: ["packages"] })).rejects.toThrow(
    "for a sandbox's fast clones",
  )
})
