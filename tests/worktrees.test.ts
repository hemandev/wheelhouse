import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as checkouts from "../src/lib/checkouts.ts"
import { ConfigError, Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as policy from "../src/lib/policy.ts"
import * as records from "../src/lib/records.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, TEMPLATE, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()
let remote = ""
let root = ""
let cfg: Ops

/** A bare "remote" with main, a tag, a pull request ref and CODEOWNERS; an ops repo that steers it by url. */
beforeEach(async () => {
  const src = await makeRepo(tmp.dir, "app-src", {
    "README.md": "# app\n",
    "src/server.ts": "export const port = 8080\n",
    ".github/CODEOWNERS": "* @core\n/src/ @backend @core\n",
    ".gitignore": ".env\nnode_modules/\n",
  })
  await commitAll(src, "first")
  await git.run(["tag", "v1"], src)
  write(join(src, "src", "server.ts"), "export const port = 9090\n")
  await commitAll(src, "port 9090")
  await git.run(["switch", "-q", "-c", "pr-branch"], src)
  write(join(src, "src", "feature.ts"), "export const feature = true\n")
  await commitAll(src, "a feature")
  await git.run(["switch", "-q", "main"], src)
  remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", src, remote], tmp.dir)
  await git.run(["update-ref", "refs/pull/7/head", "pr-branch"], remote)
  await git.run(["branch", "-q", "-D", "pr-branch"], remote)
  root = await makeOps(tmp.dir, {
    repos: `repos:\n  app:\n    url: '${remote.replaceAll("\\", "/")}'\n    about: the app service\n    protect: [.env]\n    install: echo installed > installed.txt\n`,
  })
  cfg = new Ops(root)
})

test("repos.yaml: url keys only on url repos; unknown keys refused", async () => {
  expect(cfg.repos[0]).toMatchObject({
    kind: "url",
    standing: true,
    install: "echo installed > installed.txt",
  })
  write(join(root, "repos.yaml"), "repos:\n  x:\n    path: ~/x\n    install: make\n")
  expect(() => new Ops(root)).toThrow(ConfigError)
  write(join(root, "repos.yaml"), "repos:\n  x:\n    url: https://example.com/x.git\n    colour: red\n")
  expect(() => new Ops(root)).toThrow("unknown keys")
  expect(wt.mirrorKey("git@github.com:me/app.git")).toBe("github.com/me/app")
  expect(wt.mirrorKey("https://user@gitlab.example.com/group/sub/app.git")).toBe(
    "gitlab.example.com/group/sub/app",
  )
})

test("standing worktree: made at the default branch, moved forward by sync while clean", async () => {
  // Before it exists the repo is listed as not cloned (wh ui hides it), not as a missing folder.
  const before = (await checkouts.list(root, cfg)).find((c) => c.id === "app")
  expect(before).toMatchObject({ kind: "repo", exists: false, notCloned: true })
  expect(await wt.standing(root, cfg, cfg.repos[0] as never)).toContain("created at origin/main")
  const main = join(root, "wt", "app", "main")
  expect(readFileSync(join(main, "src", "server.ts"), "utf-8")).toContain("9090")
  const list = await wt.list(root, cfg)
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ id: "app/main", standing: true, branch: null })

  // The remote moves on: sync moves the standing worktree.
  const other = join(tmp.dir, "other")
  await git.run(["clone", "-q", remote, other], tmp.dir)
  write(join(other, "src", "server.ts"), "export const port = 7070\n")
  await commitAll(other, "port 7070")
  await git.run(["push", "-q", "origin", "main"], other)
  expect((await wt.sync(root, cfg)).join(" ")).toContain("moved to origin/main")
  expect(readFileSync(join(main, "src", "server.ts"), "utf-8")).toContain("7070")
  // A local change keeps it where it is.
  write(join(main, "scratch.txt"), "x\n")
  expect((await wt.sync(root, cfg)).join(" ")).toContain("left as it is")

  // The checkouts list shows the standing worktree as the repo itself.
  const cos = await checkouts.list(root, cfg)
  expect(cos.find((c) => c.id === "app")).toMatchObject({ kind: "repo", managed: true, path: main })
  expect(cos.find((c) => c.id === "app")?.notCloned).toBeUndefined()
})

test("new worktrees: at a tag, at a pull request, on a new branch (installed in the background)", async () => {
  const tag = await wt.create(root, cfg, "app/old", { ref: "v1", install: false })
  expect(readFileSync(join(tag.path, "src", "server.ts"), "utf-8")).toContain("8080")
  const pr = await wt.create(root, cfg, "app/pr-7", { pr: 7, install: false })
  expect(existsSync(join(pr.path, "src", "feature.ts"))).toBe(true)
  await records.create(root, "workstream", "port-change", "Change the port")
  const b = await wt.create(root, cfg, "app/port", { branch: "hemandev/port", record: "port-change" })
  expect(b).toMatchObject({
    branch: "hemandev/port",
    createdBranch: true,
    records: [records.find(root, "port-change").rel(root)],
  })
  expect(records.find(root, "port-change").meta.worktrees).toEqual(["app/port"])
  let state = (await wt.list(root, cfg)).find((w) => w.id === "app/port")?.install
  for (let i = 0; i < 100 && !state?.done; i++) {
    await Bun.sleep(50)
    state = (await wt.list(root, cfg)).find((w) => w.id === "app/port")?.install
  }
  if (process.platform !== "win32") {
    expect(state?.code).toBe(0)
    expect(readFileSync(join(b.path, "installed.txt"), "utf-8").trim()).toBe("installed")
  }
  expect(wt.create(root, cfg, "app/port", {})).rejects.toThrow("exists")
  expect(wt.create(root, cfg, "nope/x", {})).rejects.toThrow("no repo")
  expect(wt.create(root, cfg, "app/Bad Slug", {})).rejects.toThrow("slug")
})

test("list checks every worktree; light leaves the git checks out and keeps the rest, in the same order", async () => {
  for (const slug of ["c", "a", "b"]) await wt.create(root, cfg, `app/${slug}`, { ref: "v1", install: false })
  write(join(root, "wt", "app", "b", "scratch.txt"), "x\n")
  const full = await wt.list(root, cfg)
  const light = await wt.list(root, cfg, { light: true })
  expect(full.map((w) => w.id)).toEqual(["app/a", "app/b", "app/c"])
  expect(light.map((w) => w.id)).toEqual(full.map((w) => w.id))
  expect(full.find((w) => w.id === "app/b")?.changes).toBe(1)
  expect(light.every((w) => w.changes === 0 && w.unpushed === 0)).toBe(true)
  expect(light.map(({ changes, unpushed, ...w }) => w)).toEqual(full.map(({ changes, unpushed, ...w }) => w))
  // The checkouts list, which uses the light one, still sees the change with its own git status.
  expect((await checkouts.list(root, cfg)).find((c) => c.id === "app/b")?.changes).toBe(1)
})

test("push: only branches made here; rebases on a moved remote branch; never forces", async () => {
  const b = await wt.create(root, cfg, "app/port", { branch: "hemandev/port", install: false })
  write(join(b.path, "src", "server.ts"), "export const port = 1234\n")
  await commitAll(b.path, "port 1234")
  expect(await wt.push(root, cfg, "app/port")).toContain("pushed hemandev/port")
  expect(
    (await git.run(["rev-parse", "--verify", "refs/heads/hemandev/port"], remote, { check: false })).code,
  ).toBe(0)

  // Someone else adds to the branch; our next commit rebases on it.
  const other = join(tmp.dir, "other")
  await git.run(["clone", "-q", "-b", "hemandev/port", remote, other], tmp.dir)
  write(join(other, "NOTES.md"), "notes\n")
  await commitAll(other, "notes")
  await git.run(["push", "-q", "origin", "hemandev/port"], other)
  write(join(b.path, "README.md"), "# app, port 1234\n")
  await commitAll(b.path, "readme")
  // Uncommitted work stays in the worktree, through the rebase, and is not pushed.
  write(join(b.path, "src", "server.ts"), "export const port = 4321 // not yet\n")
  const pushed = await wt.push(root, cfg, "app/port")
  expect(pushed).toContain("pushed")
  expect(pushed).toContain("1 uncommitted change(s) stay in the worktree")
  expect(readFileSync(join(b.path, "src", "server.ts"), "utf-8")).toContain("4321")
  const log = (await git.run(["log", "--format=%s", "hemandev/port"], remote)).stdout
  expect(log.split("\n").slice(0, 3)).toEqual(["readme", "notes", "port 1234"])
  expect((await git.run(["show", "hemandev/port:src/server.ts"], remote)).stdout).toContain("1234")

  // A branch that came from the remote was not made here.
  const theirs = await wt.create(root, cfg, "app/theirs", { branch: "main", install: false })
  expect(theirs.createdBranch).toBe(false)
  expect(wt.push(root, cfg, "app/theirs")).rejects.toThrow("not created here")
  await wt.create(root, cfg, "app/look", { install: false })
  expect(wt.push(root, cfg, "app/look")).rejects.toThrow("detached")
})

test("rm saves everything to the trash; unpushed commits need --force; restore brings it all back", async () => {
  const b = await wt.create(root, cfg, "app/work", { branch: "hemandev/work", install: false })
  write(join(b.path, "src", "server.ts"), "export const port = 1\n")
  await commitAll(b.path, "unpushed work")
  write(join(b.path, "README.md"), "# changed, not committed\n")
  write(join(b.path, "new-file.ts"), "untracked\n")
  write(join(b.path, ".env"), "TOKEN_NAME=local\n")
  mkdirSync(join(b.path, "node_modules", "big"), { recursive: true })
  writeFileSync(join(b.path, "node_modules", "big", "index.js"), "x")

  expect(wt.remove(root, cfg, "app/work")).rejects.toThrow("no remote branch has")
  const saved = await wt.remove(root, cfg, "app/work", { force: true })
  expect(existsSync(b.path)).toBe(false)
  const entry = wt.trash(root)[0]
  expect(entry?.files.toSorted()).toEqual([
    "changes.patch",
    "ignored.tar",
    "unpushed.bundle",
    "untracked.tar",
  ])

  const back = await wt.restore(root, cfg, saved.split(/[\\/]/).pop() as string)
  expect(back).toBe(b.path)
  expect(readFileSync(join(back, "src", "server.ts"), "utf-8")).toContain("port = 1")
  expect(readFileSync(join(back, "README.md"), "utf-8")).toContain("not committed")
  expect(readFileSync(join(back, "new-file.ts"), "utf-8")).toBe("untracked\n")
  expect(readFileSync(join(back, ".env"), "utf-8")).toContain("TOKEN_NAME")
  expect(existsSync(join(back, "node_modules"))).toBe(false)
  expect((await git.run(["log", "-1", "--format=%s"], back)).stdout.trim()).toBe("unpushed work")
  expect(wt.trash(root)).toHaveLength(0)

  // Old trash is pruned after 30 days.
  await git.run(["commit", "-q", "-am", "more"], back)
  await wt.remove(root, cfg, "app/work", { force: true })
  expect(wt.pruneTrash(root, 30, Date.now() + 31 * 86_400_000)).toBe(1)
})

test("history from the mirror: log, diff, show, owners, search", async () => {
  expect(await wt.log(cfg, "app")).toContain("port 9090")
  expect(await wt.log(cfg, "app", "v1..main")).not.toContain("first")
  expect(await wt.diff(cfg, "app", "v1..main", undefined, true)).toContain("src/server.ts")
  expect(await wt.show(cfg, "app", "v1:src/server.ts")).toContain("8080")
  expect(await wt.show(cfg, "app", "src/server.ts")).toContain("9090")
  expect(await wt.owners(cfg, "app", "src/server.ts")).toEqual({
    file: ".github/CODEOWNERS",
    owners: ["@backend", "@core"],
  })
  expect((await wt.owners(cfg, "app", "README.md")).owners).toEqual(["@core"])
  expect(await wt.search(cfg, "app", "port =")).toContain("src/server.ts:1:export const port = 9090")
  expect(await wt.search(cfg, "app", "no-such-thing-anywhere")).toBe("")
})

test("protect patterns apply inside a url repo's worktrees", async () => {
  const w = await wt.create(root, cfg, "app/look", { install: false })
  const ctx = new policy.Context(root)
  expect(policy.evaluate(ctx, "write", { filePath: join(w.path, ".env") }, root).rule).toBe("protected-paths")
  expect(policy.evaluate(ctx, "write", { filePath: join(w.path, "src", "server.ts") }, root).decision).toBe(
    "allow",
  )
  // stage-all is for path repos (other people's uncommitted work), not for worktrees made here
  expect(policy.evaluate(ctx, "bash", { command: "git add -A" }, w.path).decision).toBe("allow")
  expect(policy.evaluate(ctx, "bash", { command: "wh wt push app/look" }, root).rule).toBe("wt-push")
  expect(policy.evaluate(ctx, "bash", { command: "bun src/cli.ts wt push app/look" }, root).rule).toBe(
    "wt-push",
  )
})

test("wh wt rm from the CLI removes several worktrees in one go", async () => {
  await wt.create(root, cfg, "app/one", { install: false })
  await wt.create(root, cfg, "app/two", { install: false })
  const proc = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), "wt", "rm", "app/one", "app/two"], {
    env: { ...process.env, WHEELHOUSE_ROOT: root },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  expect(code).toBe(0)
  expect(out).toContain("removed app/one")
  expect(out).toContain("removed app/two")
  expect(err).toBe("")
  const ids = (await wt.list(root, cfg)).map((w) => w.id)
  expect(ids).not.toContain("app/one")
  expect(ids).not.toContain("app/two")
})
