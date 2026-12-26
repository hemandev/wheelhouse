import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as git from "../src/lib/git.ts"
import * as records from "../src/lib/records.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(90_000)

const tmp = useTmp()
let remote = ""
let root = ""
let cfg: Ops
const posix = process.platform !== "win32"

beforeEach(async () => {
  const src = await makeRepo(tmp.dir, "app-src", { "README.md": "# app\n", ".gitignore": "records/\n" })
  await commitAll(src, "first")
  remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", src, remote], tmp.dir)
  root = await makeOps(tmp.dir, {
    repos: `repos:\n  app:\n    url: '${remote.replaceAll("\\", "/")}'\n    about: the app\n`,
  })
  cfg = new Ops(root)
})

const repo = () => cfg.repos[0] as never
const mirror = () => wt.mirrorDir(repo())

function hook(name: string, body: string) {
  const f = join(mirror(), "hooks", name)
  write(f, `#!/bin/sh\n${body}\n`)
  chmodSync(f, 0o755)
}

async function other(name = "other") {
  const d = join(tmp.dir, name)
  await git.run(["clone", "-q", remote, d], tmp.dir)
  return d
}

test("a worktree add that fails leaves nothing behind, so the retry works", async () => {
  if (!posix) return
  await wt.ensureMirror(repo())
  hook("post-checkout", "echo checkout broke >&2\nexit 3")
  const path = join(root, "wt", "app", "feat")
  await expect(wt.create(root, cfg, "app/feat", { branch: "me/feat", install: false })).rejects.toThrow(
    "running the command again starts afresh",
  )
  expect(existsSync(path)).toBe(false)
  expect((await git.run(["worktree", "list"], mirror())).stdout).not.toContain("feat")
  expect((await git.run(["branch", "--list", "me/feat"], mirror())).stdout.trim()).toBe("")
  rmSync(join(mirror(), "hooks", "post-checkout"))
  const w = await wt.create(root, cfg, "app/feat", { branch: "me/feat", install: false })
  expect(w).toMatchObject({ branch: "me/feat", createdBranch: true })
})

test("a worktree add that times out is cleaned up the same way", async () => {
  if (!posix) return
  await wt.ensureMirror(repo())
  hook("post-checkout", "sleep 3")
  const path = join(root, "wt", "app", "slow")
  mkdirSync(join(root, "wt", "app"), { recursive: true })
  await expect(
    wt.addWorktree(mirror(), path, ["--detach", path, "refs/remotes/origin/main"], { timeoutMs: 500 }),
  ).rejects.toThrow("timed out")
  expect(existsSync(path)).toBe(false)
  expect(wt.ADD_TIMEOUT_MS).toBe(600_000)
})

test("installs run through mise when the worktree pins its tools", async () => {
  if (!posix) return
  const bin = join(tmp.dir, "bin")
  write(join(bin, "mise"), "#!/bin/sh\nexit 0\n")
  chmodSync(join(bin, "mise"), 0o755)
  const path = join(tmp.dir, "checkout")
  mkdirSync(path, { recursive: true })
  const saved = process.env.PATH
  try {
    process.env.PATH = `${bin}:${saved}`
    expect(wt.withPinnedTools(path, "pnpm install")).toBe("pnpm install")
    write(join(path, ".tool-versions"), "nodejs 22.11.0\n")
    expect(wt.withPinnedTools(path, "pnpm install && pnpm it's")).toBe(
      `MISE_TRUSTED_CONFIG_PATHS='${path}' mise exec -- sh -c 'pnpm install && pnpm it'\\''s'`,
    )
    expect(wt.pinsWithoutMise(path)).toBeNull()
    process.env.PATH = "/nowhere"
    expect(wt.withPinnedTools(path, "pnpm install")).toBe("pnpm install")
    // without mise the pin is not honoured, and wh wt new and the step's log say so
    expect(wt.pinsWithoutMise(path)).toBe(".tool-versions")
  } finally {
    process.env.PATH = saved
  }
})

test("a refused push shows the hook's own reasons, not only git's last line", async () => {
  const stderr = [
    "running lint…",
    "src/a.ts:3 unused variable",
    "ERROR: lint failed (1 problem)",
    "✗ typecheck",
    "error: failed to push some refs to '/tmp/app.git'",
  ].join("\n")
  const shown = wt.pushFailure(stderr)
  expect(shown).toContain("ERROR: lint failed")
  expect(shown).toContain("✗ typecheck")
  expect(shown).toContain("failed to push some refs")
  expect(shown).not.toContain("running lint")
  // No line that looks like an error: the last lines, whatever they say.
  const plain = wt.pushFailure(`${Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n")}\n`)
  expect(plain).toContain("line 29")
  expect(plain).not.toContain("line 10\n")
  if (!posix) return
  const w = await wt.create(root, cfg, "app/hooked", { branch: "me/hooked", install: false })
  write(join(w.path, "b.txt"), "b\n")
  await commitAll(w.path, "b")
  hook("pre-push", "echo 'checking...' >&2\necho 'ERROR: tests must pass before pushing' >&2\nexit 1")
  await expect(wt.push(root, cfg, "app/hooked")).rejects.toThrow("ERROR: tests must pass before pushing")
})

test("push never rebases a branch the remote has nothing new on, so a merge stays a merge", async () => {
  const w = await wt.create(root, cfg, "app/m", { branch: "me/m", install: false })
  write(join(w.path, "mine.txt"), "1\n")
  await commitAll(w.path, "mine")
  await wt.push(root, cfg, "app/m")
  const o = await other()
  write(join(o, "main.txt"), "m\n")
  await commitAll(o, "main moved")
  await git.run(["push", "-q", "origin", "main"], o)
  await git.run(["fetch", "-q", "origin"], mirror())
  await git.run(["merge", "-q", "--no-edit", "origin/main"], w.path)
  const head = (await git.run(["rev-parse", "HEAD"], w.path)).stdout.trim()
  // The remote branch is unchanged (an ancestor of HEAD): pushed as it is, the merge commit itself.
  await wt.push(root, cfg, "app/m")
  expect((await git.run(["rev-parse", "me/m"], remote)).stdout.trim()).toBe(head)
  expect((await git.run(["rev-list", "--merges", "--count", "me/m"], remote)).stdout.trim()).toBe("1")
  // The remote branch moves (a teammate's commit): rebased with the merge recreated, not flattened.
  await git.run(["fetch", "-q", "origin"], o)
  await git.run(["switch", "-q", "me/m"], o)
  write(join(o, "theirs.txt"), "t\n")
  await commitAll(o, "theirs")
  await git.run(["push", "-q", "origin", "me/m"], o)
  write(join(w.path, "mine2.txt"), "2\n")
  await commitAll(w.path, "mine 2")
  await wt.push(root, cfg, "app/m")
  expect((await git.run(["rev-list", "--merges", "--count", "me/m"], remote)).stdout.trim()).toBe("1")
  // main's own commit is in the branch's history (merged), not copied onto it.
  expect(
    (await git.run(["merge-base", "--is-ancestor", "main", "me/m"], remote, { check: false })).code,
  ).toBe(0)
  expect((await git.run(["log", "--format=%s", "main..me/m"], remote)).stdout).not.toContain("main moved")
  expect((await git.run(["log", "--format=%s", "me/m"], remote)).stdout).toContain("theirs")
  // A branch never pushed: no rebase either.
  const n = await wt.create(root, cfg, "app/n", { branch: "me/n", install: false })
  await git
    .run(["merge", "-q", "--no-ff", "--no-edit", "-m", "merge main", "origin/main"], n.path)
    .catch(() => null)
  write(join(n.path, "n.txt"), "n\n")
  await commitAll(n.path, "n")
  const nHead = (await git.run(["rev-parse", "HEAD"], n.path)).stdout.trim()
  await wt.push(root, cfg, "app/n")
  expect((await git.run(["rev-parse", "me/n"], remote)).stdout.trim()).toBe(nHead)
})

test("push: a conflicting rebase onto the moved remote branch is aborted, nothing left in progress", async () => {
  const w = await wt.create(root, cfg, "app/c", { branch: "me/c", install: false })
  write(join(w.path, "c.txt"), "mine\n")
  await commitAll(w.path, "c")
  await wt.push(root, cfg, "app/c")
  const o = await other()
  await git.run(["switch", "-q", "me/c"], o)
  write(join(o, "c.txt"), "theirs\n")
  await commitAll(o, "theirs")
  await git.run(["push", "-q", "origin", "me/c"], o)
  write(join(w.path, "c.txt"), "mine again\n")
  await commitAll(w.path, "c2")
  await expect(wt.push(root, cfg, "app/c")).rejects.toThrow("The rebase was aborted")
  expect(await git.inProgress(w.path)).toBeNull()
})

test("mise's own files are not changes: a merged worktree with only them is cleaned up", async () => {
  expect(wt.toolNoise({ xy: "??", path: "mise.lock" })).toBe(true)
  expect(wt.toolNoise({ xy: "??", path: "pkg/.mise.lock" })).toBe(true)
  expect(wt.toolNoise({ xy: "??", path: ".mise/tasks/x" })).toBe(true)
  expect(wt.toolNoise({ xy: " M", path: "mise.lock" })).toBe(false)
  expect(wt.toolNoise({ xy: "??", path: "src/mise.ts" })).toBe(false)
  const w = await wt.create(root, cfg, "app/done", { branch: "me/done", install: false })
  write(join(w.path, "d.txt"), "d\n")
  await commitAll(w.path, "d")
  await wt.push(root, cfg, "app/done")
  // Merged on the code host, the branch deleted; mise wrote its files meanwhile.
  await git.run(["update-ref", "refs/heads/main", "refs/heads/me/done"], remote)
  await git.run(["update-ref", "-d", "refs/heads/me/done"], remote)
  await git.run(["fetch", "-q", "--prune", "origin"], mirror())
  write(join(w.path, ".mise.lock"), "x\n")
  write(join(w.path, ".mise", "tasks", "t"), "x\n")
  expect((await wt.list(root, cfg))[0]?.changes).toBe(0)
  expect((await wt.finished(root, cfg)).map((f) => f.id)).toEqual(["app/done"])
  write(join(w.path, "real.txt"), "x\n")
  expect((await wt.finished(root, cfg)).map((f) => f.id)).toEqual([])
})

test("a worktree inside another (an ops repo's records/ mount) is not listed apart, and keeps the outer one", async () => {
  await records.create(root, "workstream", "outer-work", "Outer")
  const outer = await wt.create(root, cfg, "app/outer", { record: "outer-work", install: false })
  await git.run(
    ["worktree", "add", "-q", "-b", "records", join(outer.path, "records"), "origin/main"],
    mirror(),
  )
  const list = await wt.list(root, cfg)
  expect(list.map((w) => w.id)).toEqual(["app/outer"])
  expect(list[0]?.holds).toHaveLength(1)
  records.setStatus(records.find(root, "outer-work"), "done")
  expect(await wt.finished(root, cfg)).toEqual([])
  await expect(wt.remove(root, cfg, "app/outer")).rejects.toThrow("holds another worktree")
  expect(existsSync(join(outer.path, "records", "README.md"))).toBe(true)
})

test("doctor warns about a standing worktree with local changes", async () => {
  await wt.standing(root, cfg, repo())
  write(join(root, "wt", "app", "main", "scratch.txt"), "x\n")
  const r = await doctor.run(root)
  const c = r.checks.find((x) => x.id === "wt.app/main")
  expect(c).toMatchObject({ state: "warn" })
  expect(c?.message).toContain("wh sync no longer refreshes it")
  expect(c?.fix).toContain("wh wt new app/<slug>")
  expect(readFileSync(join(root, "wt", "app", "main", "scratch.txt"), "utf-8")).toBe("x\n")
})
