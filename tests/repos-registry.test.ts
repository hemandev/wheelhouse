import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ConfigError, Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as policy from "../src/lib/policy.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()
let remote = ""
let root = ""

beforeEach(async () => {
  const src = await makeRepo(tmp.dir, "app-src", { "README.md": "# app\n", ".gitignore": "node_modules/\n" })
  await commitAll(src, "first")
  remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", src, remote], tmp.dir)
  root = await makeOps(tmp.dir, { repos: "repos: {}\n" })
})

const url = () => remote.replaceAll("\\", "/")

test("clone: on-request is never cloned in the background, by doctor or by a read; naming it is the request", async () => {
  write(
    join(root, "repos.yaml"),
    `repos:\n  app:\n    url: '${url()}'\n    about: the app\n    clone: on-request\n    size_hint: 1.5 GB\n`,
  )
  const cfg = new Ops(root)
  const repo = cfg.repos[0] as never
  expect(await wt.sync(root, cfg)).toEqual(["app: not cloned (clone: on-request)"])
  expect(wt.ensureMirror(repo)).rejects.toThrow("cloned only on request (1.5 GB)")
  expect(wt.log(cfg, "app")).rejects.toThrow("wh repos sync app")
  expect(wt.create(root, cfg, "app/try")).rejects.toThrow("on request")
  expect(wt.mirrored(repo)).toBe(false)
  // Naming a repo that is not cloned yet asks (a first clone can be large), in either spelling.
  const before = new policy.Context(root)
  for (const command of ["wh repos sync app", "bun src/cli.ts repos sync app"]) {
    const d = policy.evaluate(before, "bash", { command }, root)
    expect(d).toMatchObject({ decision: "ask", rule: "repos-sync-named" })
    expect(d.reason).toContain("app is not cloned here yet")
    expect(d.reason).toContain("1.5 GB")
  }
  await wt.standing(root, cfg, repo, { requested: true })
  expect(wt.mirrored(repo)).toBe(true)
  // Once mirrored, it is kept fresh like any other.
  expect((await wt.sync(root, cfg))[0]).toContain("app/main")
  // Syncing it again is only a fetch: no question. A repo that is not in repos.yaml still asks.
  const ctx = new policy.Context(root)
  expect(policy.evaluate(ctx, "bash", { command: "wh repos sync app" }, root).decision).toBe("allow")
  expect(policy.evaluate(ctx, "bash", { command: "bun src/cli.ts repos sync app" }, root).decision).toBe(
    "allow",
  )
  expect(policy.evaluate(ctx, "bash", { command: "wh repos sync nope" }, root)).toMatchObject({
    decision: "ask",
    rule: "repos-sync-named",
  })
  expect(policy.evaluate(ctx, "bash", { command: "wh repos sync" }, root).decision).toBe("allow")
})

test("repos.local.yaml: your own repos, and keys of the team's changed for you", async () => {
  write(join(root, "repos.yaml"), `repos:\n  app:\n    url: '${url()}'\n    about: the app\n`)
  write(
    join(root, "repos.local.yaml"),
    `repos:\n  app:\n    standing: false\n    local_files: [.env]\n  scratchpad:\n    path: ~/scratchpad\n    about: mine\n`,
  )
  const cfg = new Ops(root)
  expect(cfg.repos.map((r) => r.name)).toEqual(["app", "scratchpad"])
  expect(cfg.repos[0]).toMatchObject({ standing: false, localFiles: [".env"], about: "the app" })
  expect(readFileSync(join(root, ".gitignore"), "utf-8")).toContain("repos.local.yaml")
})

test("url checks and new keys", () => {
  const bad = [
    "repos:\n  x:\n    url: https://me:secret@example.com/x.git\n",
    "repos:\n  x:\n    url: https://example.com/x.git?token=1\n",
    "repos:\n  x:\n    url: https://example.com/x.git\n    clone: sometimes\n",
    "repos:\n  x:\n    url: https://example.com/x.git\n    codegen_on: never\n",
    "repos:\n  x:\n    url: https://example.com/x.git\n    local_files: [../outside]\n",
  ]
  for (const text of bad) {
    write(join(root, "repos.yaml"), text)
    expect(() => new Ops(root)).toThrow(ConfigError)
  }
  write(join(root, "repos.yaml"), "repos:\n  x:\n    url: git@github.com:me/x.git\n    codegen_on: demand\n")
  expect(new Ops(root).repos[0]).toMatchObject({ codegenOn: "demand", clone: "auto" })
})

test("a clone whose first fetch never finished is finished by the next use", async () => {
  write(join(root, "repos.yaml"), `repos:\n  app:\n    url: '${url()}'\n    about: the app\n`)
  const cfg = new Ops(root)
  const repo = cfg.repos[0] as never
  const dir = wt.mirrorDir(repo)
  // What a clone that died after `git clone --bare`, before its fetch, leaves behind.
  await git.run(["clone", "-q", "--bare", remote, dir], tmp.dir)
  expect(wt.mirrored(repo)).toBe(true)
  await wt.ensureMirror(repo)
  const refs = (await git.run(["for-each-ref", "--format=%(refname)"], dir)).stdout
  expect(refs).toContain("refs/remotes/origin/main")
  expect(refs).not.toContain("refs/heads/main")
})

test("tool files and exclude: never a change; local_files linked into new worktrees", async () => {
  write(
    join(root, "repos.yaml"),
    `repos:\n  app:\n    url: '${url()}'\n    about: the app\n    exclude: [coverage/]\n    local_files: [.env, data/dev.db]\n`,
  )
  const cfg = new Ops(root)
  const repo = cfg.repos[0] as never
  const from = join(tmp.dir, "old-checkout")
  write(join(from, ".env"), "PORT=1\n")
  const rows = wt.localFiles(repo, from)
  expect(rows).toEqual([
    { path: ".env", present: true, imported: true },
    { path: "data/dev.db", present: false, imported: false },
  ])
  const w = await wt.create(root, cfg, "app/try")
  expect(readFileSync(join(w.path, ".env"), "utf-8")).toBe("PORT=1\n")
  if (process.platform !== "win32") expect(lstatSync(join(w.path, ".env")).isSymbolicLink()).toBe(true)
  write(join(w.path, "mise.lock"), "x\n")
  write(join(w.path, "coverage", "index.html"), "x\n")
  expect((await wt.list(root, cfg))[0]?.changes).toBe(0)
  write(join(w.path, "real.txt"), "x\n")
  expect((await wt.list(root, cfg))[0]?.changes).toBe(1)
  expect(existsSync(join(w.path, "data", "dev.db"))).toBe(false)
})
