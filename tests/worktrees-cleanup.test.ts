import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as records from "../src/lib/records.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(90_000)

const tmp = useTmp()
let src = ""
let remote = ""
let root = ""
let cfg: Ops

beforeEach(async () => {
  src = await makeRepo(tmp.dir, "app-src", { "README.md": "# app\n" })
  // Old commits, so a worktree at them is as old as its creation date says.
  Object.assign(process.env, {
    GIT_AUTHOR_DATE: "2020-01-01T00:00:00",
    GIT_COMMITTER_DATE: "2020-01-01T00:00:00",
  })
  await commitAll(src, "first")
  write(join(src, "a.txt"), "a\n")
  await commitAll(src, "Add a (#12)")
  delete process.env.GIT_AUTHOR_DATE
  delete process.env.GIT_COMMITTER_DATE
  remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", src, remote], tmp.dir)
  root = await makeOps(tmp.dir, {
    repos: `repos:\n  app:\n    url: '${remote.replaceAll("\\", "/")}'\n    about: the app\n`,
  })
  cfg = new Ops(root)
})

const ids = async () => (await wt.list(root, cfg)).map((w) => w.id).toSorted()

test("cleanup: closed records, merged branches and stale worktrees go to the trash; work in progress stays", async () => {
  await wt.standing(root, cfg, cfg.repos[0] as never)
  await records.create(root, "workstream", "done-work", "Done")
  await records.create(root, "workstream", "live-work", "Live")
  await wt.create(root, cfg, "app/closed", { record: "done-work", install: false })
  await wt.create(root, cfg, "app/live", { record: "live-work", install: false })
  records.setStatus(records.find(root, "done-work"), "done")
  // Untouched for three weeks.
  await wt.create(root, cfg, "app/old", { install: false })
  const state = join(root, ".cache", "wt", "worktrees.json")
  const s = JSON.parse(readFileSync(state, "utf-8"))
  s["app/old"].created = new Date(Date.now() - 21 * 86_400_000).toISOString()
  write(state, JSON.stringify(s))
  // A branch pushed, then squash-merged and deleted on the remote.
  const merged = await wt.create(root, cfg, "app/merged", { branch: "me/merged", install: false })
  write(join(merged.path, "m.txt"), "m\n")
  await commitAll(merged.path, "m")
  await wt.push(root, cfg, "app/merged")
  write(join(src, "m.txt"), "m\n")
  await commitAll(src, "m (#13)")
  await git.run(["push", "-q", remote, "main"], src)
  await git.run(["push", "-q", remote, "--delete", "me/merged"], src)
  await git.run(["fetch", "-q", "--prune", "origin"], wt.mirrorDir(cfg.repos[0] as never))
  // Dirty and unpushed ones are never touched.
  const dirty = await wt.create(root, cfg, "app/dirty", { install: false })
  write(join(dirty.path, "wip.txt"), "wip\n")
  const local = await wt.create(root, cfg, "app/local", { branch: "me/local", install: false })
  write(join(local.path, "l.txt"), "l\n")
  await commitAll(local.path, "l")

  const found = Object.fromEntries((await wt.finished(root, cfg)).map((f) => [f.id, f.why]))
  expect(Object.keys(found).toSorted()).toEqual(["app/closed", "app/merged", "app/old"])
  expect(found["app/old"]).toContain("untouched for 21 days")
  expect(found["app/closed"]).toContain("record is closed")
  expect(found["app/merged"]).toContain("merged and deleted")
  const notes = await wt.sync(root, cfg)
  expect(notes.join("\n")).toContain("app/closed: moved to the trash")
  expect(await ids()).toEqual(expect.arrayContaining(["app/dirty", "app/live", "app/local", "app/main"]))
  expect(await ids()).not.toContain("app/closed")
  expect(wt.trash(root).map((t) => t.id)).toEqual(expect.arrayContaining(["app/closed", "app/merged"]))

  write(join(root, "config.local.yaml"), "worktrees:\n  cleanup: suggest\n")
  cfg = new Ops(root)
  await records.create(root, "workstream", "later", "Later")
  await wt.create(root, cfg, "app/later", { record: "later", install: false })
  records.setStatus(records.find(root, "later"), "done")
  await wt.sync(root, cfg)
  expect(await ids()).toContain("app/later")
})

test("worktrees.max caps pinned worktrees", async () => {
  write(join(root, "config.local.yaml"), "worktrees:\n  max: 1\n")
  cfg = new Ops(root)
  await wt.standing(root, cfg, cfg.repos[0] as never)
  await wt.create(root, cfg, "app/one", { install: false })
  expect(wt.create(root, cfg, "app/two", { install: false })).rejects.toThrow("worktrees.max 1")
})

test("patch writes a worktree's changes into a record's evidence", async () => {
  await records.create(root, "investigation", "why-slow", "Why slow")
  const w = await wt.create(root, cfg, "app/exp", { branch: "me/exp", install: false })
  write(join(w.path, "a.txt"), "a, faster\n")
  await commitAll(w.path, "faster")
  write(join(w.path, "new.txt"), "new\n")
  const out = await wt.patch(root, cfg, "app/exp", "why-slow")
  const text = readFileSync(out, "utf-8")
  expect(out).toContain(join("evidence", "app-exp.patch"))
  expect(text).toContain("+a, faster")
  expect(text).toContain("+new")
  // The worktree is left as it was: new.txt still untracked.
  expect((await git.run(["status", "--porcelain"], w.path)).stdout).toContain("?? new.txt")
})

test("adopt moves an existing mirror and its worktrees in, without cloning", async () => {
  // An older layout: a mirror inside the ops repo, HEAD on a remote ref, a leftover branch, two worktrees.
  const old = join(root, "mirrors", "app.git")
  await git.run(["clone", "-q", "--bare", remote, old], tmp.dir)
  await git.run(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], old)
  await git.run(["fetch", "-q", "origin"], old)
  await git.run(["worktree", "add", "-q", "--detach", join(root, "wt", "app", "main"), "origin/main"], old)
  await git.run(
    ["worktree", "add", "-q", "-b", "me/feature", join(root, "wt", "app", "feature"), "origin/main"],
    old,
  )
  await git.run(["update-ref", "refs/heads/wt-anchor-1", "refs/remotes/origin/main"], old)
  await git.run(["symbolic-ref", "HEAD", "refs/remotes/origin/main"], old)
  await git.run(["update-ref", "-d", "refs/heads/main"], old)

  const out = (await wt.adopt(root, cfg, "app", old)).join("\n")
  expect(out).toContain("moved")
  expect(out).toContain("wt-anchor-1")
  expect(existsSync(old)).toBe(false)
  const mirror = wt.mirrorDir(cfg.repos[0] as never)
  expect((await git.run(["symbolic-ref", "HEAD"], mirror)).stdout.trim()).toBe("refs/heads/main")
  const list = await wt.list(root, cfg)
  expect(list.map((w) => [w.id, w.standing, w.createdBranch])).toEqual([
    ["app/feature", false, true],
    ["app/main", true, false],
  ])
  // It works as a wheelhouse mirror now: a new branch worktree, and the old one still opens.
  await wt.create(root, cfg, "app/next", { branch: "me/next", install: false })
  expect((await git.run(["status", "--porcelain"], join(root, "wt", "app", "feature"))).code).toBe(0)
  expect(wt.adopt(root, cfg, "app", old)).rejects.toThrow("mirrored already")
})

test("history: log as data with PR numbers, first parent, pr/N refs, fixed-string search", async () => {
  const entries = await wt.logEntries(cfg, "app", undefined, 5, { firstParent: true })
  expect(entries[0]).toMatchObject({ subject: "Add a (#12)", pr: 12 })
  expect(entries[1]?.pr).toBeNull()
  await git.run(["update-ref", "refs/pull/7/head", "HEAD~1"], remote)
  expect(await wt.log(cfg, "app", "pr/7..main")).toContain("Add a (#12)")
  write(join(src, "flags.ts"), 'const f = "new-checkout.enabled"\n')
  await commitAll(src, "flag")
  await git.run(["push", "-q", remote, "main"], src)
  await wt.ensureMirror(cfg.repos[0] as never)
  expect(await wt.search(cfg, "app", "new-checkout.enabled", undefined, 200, true)).toContain("flags.ts:1:")
  expect(await wt.search(cfg, "app", "new-checkoutXenabled", undefined, 200, true)).toBe("")
})
