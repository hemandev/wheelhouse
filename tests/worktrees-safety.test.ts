import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, renameSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(90_000)

const tmp = useTmp()
let remote = ""
let root = ""
let cfg: Ops

beforeEach(async () => {
  const src = await makeRepo(tmp.dir, "app-src", { "README.md": "# app\n", "a.txt": "a\n" })
  await commitAll(src, "first")
  remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", src, remote], tmp.dir)
  root = await makeOps(tmp.dir, {
    repos: `repos:\n  app:\n    url: '${remote.replaceAll("\\", "/")}'\n    about: the app\n    install: echo installed > installed.txt\n    codegen: echo generated > generated.txt\n    codegen_on: demand\n`,
  })
  cfg = new Ops(root)
})

/** A second clone of the remote, to play the code host or a teammate. */
async function other(name = "other") {
  const d = join(tmp.dir, name)
  await git.run(["clone", "-q", remote, d], tmp.dir)
  return d
}

test("push keeps a merge of the default branch as a merge", async () => {
  const w = await wt.create(root, cfg, "app/feat", { branch: "me/feat", install: false })
  write(join(w.path, "feat.txt"), "1\n")
  await commitAll(w.path, "feat 1")
  await wt.push(root, cfg, "app/feat")
  // main moves on, and the branch merges it in.
  const o = await other()
  write(join(o, "main.txt"), "m\n")
  await commitAll(o, "main moved")
  await git.run(["push", "-q", "origin", "main"], o)
  await git.run(["fetch", "-q", "origin"], wt.mirrorDir(cfg.repos[0] as never))
  await git.run(["merge", "-q", "--no-edit", "origin/main"], w.path)
  // Someone else pushes to the branch meanwhile, so push has to rebase.
  await git.run(["fetch", "-q", "origin"], o)
  await git.run(["switch", "-q", "me/feat"], o)
  write(join(o, "theirs.txt"), "t\n")
  await commitAll(o, "theirs")
  await git.run(["push", "-q", "origin", "me/feat"], o)
  await wt.push(root, cfg, "app/feat")
  const merges = (await git.run(["rev-list", "--merges", "--count", "me/feat"], remote)).stdout.trim()
  expect(merges).toBe("1")
})

test("unpushed: a branch squash-merged and deleted on the remote counts as pushed", async () => {
  const w = await wt.create(root, cfg, "app/sq", { branch: "me/sq", install: false })
  write(join(w.path, "a.txt"), "a changed\n")
  await commitAll(w.path, "change a")
  write(join(w.path, "b.txt"), "b\n")
  await commitAll(w.path, "add b")
  expect((await wt.list(root, cfg)).find((x) => x.id === "app/sq")?.unpushed).toBe(2)
  // The code host squash-merges it into main and deletes the branch.
  const o = await other()
  write(join(o, "a.txt"), "a changed\n")
  write(join(o, "b.txt"), "b\n")
  await commitAll(o, "squashed (#1)")
  await git.run(["push", "-q", "origin", "main"], o)
  await wt.sync(root, cfg)
  expect((await wt.list(root, cfg)).find((x) => x.id === "app/sq")?.unpushed).toBe(0)
  expect(await wt.remove(root, cfg, "app/sq")).toContain("trash")
  // Work that is not on main stays unpushed.
  const w2 = await wt.create(root, cfg, "app/real", { branch: "me/real", install: false })
  write(join(w2.path, "c.txt"), "c\n")
  await commitAll(w2.path, "add c")
  expect((await wt.list(root, cfg)).find((x) => x.id === "app/real")?.unpushed).toBe(1)
})

test("new works offline from the last fetch, with a note", async () => {
  await wt.create(root, cfg, "app/first", { install: false })
  // The remote goes away (offline, or the host is down).
  const gone = `${remote}.gone`
  renameSync(remote, gone)
  const notes: string[] = []
  // Make the last fetch look old, so a fetch is tried.
  const old = new Date("2020-01-01")
  utimesSync(join(wt.mirrorDir(cfg.repos[0] as never), "FETCH_HEAD"), old, old)
  const w = await wt.create(root, cfg, "app/offline", { install: false, notes })
  expect(existsSync(join(w.path, "a.txt"))).toBe(true)
  expect(notes.join(" ")).toContain("working from the last fetch")
})

test("codegen on demand: wh wt run, waited on or left in the background", async () => {
  const w = await wt.create(root, cfg, "app/gen", {})
  let s = (await wt.list(root, cfg)).find((x) => x.id === "app/gen")
  for (let i = 0; i < 100 && !s?.install?.done; i++) {
    await Bun.sleep(50)
    s = (await wt.list(root, cfg)).find((x) => x.id === "app/gen")
  }
  expect(s?.codegen).toBeNull()
  expect(existsSync(join(w.path, "generated.txt"))).toBe(false)
  if (process.platform === "win32") return
  const done = await wt.runStep(root, cfg, "app/gen", "codegen", 20_000)
  expect(done).toMatchObject({ done: true, code: 0, died: false })
  expect(readFileSync(join(w.path, "generated.txt"), "utf-8").trim()).toBe("generated")
  expect(wt.runStep(root, cfg, "app/nope", "codegen")).rejects.toThrow("no worktree")
})

test("two fetches of one mirror wait for each other", async () => {
  const repo = cfg.repos[0] as never
  await wt.ensureMirror(repo)
  const both = await Promise.all([wt.ensureMirror(repo), wt.ensureMirror(repo)])
  expect(both[0]).toBe(both[1])
  expect(existsSync(`${wt.mirrorDir(repo)}.lock`)).toBe(false)
})
