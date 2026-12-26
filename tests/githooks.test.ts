import { expect, setDefaultTimeout, test } from "bun:test"
import { statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import * as githooks from "../src/lib/githooks.ts"
import * as records from "../src/lib/records.ts"
import * as sharing from "../src/lib/sharing.ts"
import * as ops from "../src/lib/ops.ts"
import { scanFiles } from "../src/lib/scan.ts"
import { TEMPLATE, commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

// Real commits and pushes through the hooks, each starting bun: slow on Windows.
setDefaultTimeout(90_000)

const tmp = useTmp()
const TOKEN = `ghp_${"a".repeat(36)}`

async function commit(repo: string, message: string) {
  await git.run(["add", "-A"], repo)
  return git.run(["commit", "-q", "-m", message], repo, { check: false, timeoutMs: 60_000 })
}

test("parseAdded: file and line of every added line", () => {
  const diff = [
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,0 +2,2 @@",
    "+two",
    "+++three",
    "diff --git a/gone.txt b/gone.txt",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-x",
  ].join("\n")
  expect(githooks.parseAdded(diff)).toEqual([
    { file: "a.txt", line: 2, text: "two" },
    { file: "a.txt", line: 3, text: "++three" },
  ])
})

test("the kernel's own files pass the scan, so a new ops repo can always push", async () => {
  const manifest = ops.loadManifest(TEMPLATE)
  const files = [
    ...Object.keys(await ops.kernelFiles(TEMPLATE, manifest)),
    ...Object.values(manifest.seeded).flatMap((seed) => [
      seed.replace("{mode}", "solo"),
      seed.replace("{mode}", "team"),
    ]),
  ].map((f) => join(TEMPLATE, f))
  expect(scanFiles(files, TEMPLATE, {}).map((f) => `${f.file}:${f.line} ${f.kind}`)).toEqual([])
})

test("a new ops repo has its hooks on, executable, and a commit with a credential is refused", async () => {
  const root = await makeOps(tmp.dir)
  expect((await githooks.state(root)).state).toBe("ok")
  if (process.platform !== "win32")
    expect(statSync(join(root, ".githooks", "pre-commit")).mode.toString(8)).toMatch(/755$/)
  await commitAll(root, "init")
  write(join(root, "notes.md"), `the key is ${TOKEN}\n`)
  const r = await commit(root, "add notes")
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain("notes.md:1 (github-token)")
  expect(r.stderr).not.toContain(TOKEN)
  write(join(root, "notes.md"), `a test fixture ${TOKEN} wheelhouse:allow\n`)
  expect((await commit(root, "fixture")).code).toBe(0)
})

test("records/: the email check applies as in autosave; a plain push of the records branch is refused", async () => {
  const remote = join(tmp.dir, "remote.git")
  await git.run(["init", "-q", "--bare", remote], tmp.dir)
  const root = await makeOps(tmp.dir, { mode: "team" })
  await git.run(["remote", "add", "origin", remote], root)
  await commitAll(root, "init")
  const rec = join(root, "records")
  write(join(rec, "notes.md"), "ask someone@elsewhere.org\n")
  const r = await commit(rec, "notes")
  expect(r.stderr).toContain("email address outside internal domains")
  write(join(rec, "notes.md"), "nothing personal\n")
  expect((await commit(rec, "notes")).code).toBe(0)

  const raw = await git.run(["push", "-q", "origin", "records"], rec, { check: false, timeoutMs: 60_000 })
  expect(raw.code).not.toBe(0)
  expect(raw.stderr).toContain("wh record push")
  const ok = await git.run(["push", "-q", "origin", "records"], rec, {
    check: false,
    timeoutMs: 60_000,
    env: { [githooks.RECORD_PUSH_ENV]: "1" },
  })
  expect(ok.code).toBe(0)
})

test("wh record push still publishes through the hook", async () => {
  const remote = join(tmp.dir, "remote.git")
  await git.run(["init", "-q", "--bare", remote], tmp.dir)
  const root = await makeOps(tmp.dir)
  await git.run(["remote", "add", "origin", remote], root)
  await commitAll(root, "init")
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  await sharing.autosave(root)
  const result = await sharing.push(root)
  expect(result.published.length).toBeGreaterThan(0)
  expect((await git.run(["ls-remote", remote, "records"], tmp.dir)).stdout).toContain("refs/heads/records")
})

test("pre-push scans only what the push adds", async () => {
  const remote = join(tmp.dir, "remote.git")
  await git.run(["init", "-q", "--bare", remote], tmp.dir)
  const root = await makeOps(tmp.dir)
  await git.run(["remote", "add", "origin", remote], root)
  write(join(root, "old.md"), `${TOKEN} wheelhouse:allow\n`)
  await commitAll(root, "init")
  expect(
    (await git.run(["push", "-q", "origin", "main"], root, { check: false, timeoutMs: 60_000 })).code,
  ).toBe(0)
  write(join(root, "new.md"), `${TOKEN}\n`)
  await commitAll(root, "slipped in, hooks skipped")
  const r = await git.run(["push", "-q", "origin", "main"], root, { check: false, timeoutMs: 60_000 })
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain("new.md:1")
  expect(r.stderr).not.toContain("old.md")
})

test("state and ensure: never over the user's own hooks path; a moved copy is repaired", async () => {
  const root = await makeOps(tmp.dir)
  await git.run(["config", "core.hooksPath", ".husky"], root)
  expect((await githooks.state(root)).state).toBe("other")
  expect(await githooks.ensure(root)).toBeNull()
  expect((await git.run(["config", "core.hooksPath"], root)).stdout.trim()).toBe(".husky")
  await git.run(["config", "core.hooksPath", join(tmp.dir, "old-place", ".githooks")], root)
  expect((await githooks.state(root)).state).toBe("moved")
  expect(await githooks.ensure(root)).toContain("moved")
  expect((await githooks.state(root)).state).toBe("ok")
  await git.run(["config", "--unset", "core.hooksPath"], root)
  expect(await githooks.ensure(root)).toContain("enabled")
})

test("in linked worktrees of the ops repo the hooks path is relative, so no worktree's path dangles", async () => {
  const root = await makeOps(tmp.dir)
  await commitAll(root, "ops")
  const a = join(tmp.dir, "wt-a")
  const b = join(tmp.dir, "wt-b")
  await git.run(["worktree", "add", "-q", "-b", "a", a], root)
  await git.run(["worktree", "add", "-q", "-b", "b", b], root)
  // the shared config holds worktree a's absolute path, as an older session hook in a left it
  await git.run(["config", "core.hooksPath", join(a, ".githooks")], root)
  expect((await githooks.state(a)).state).toBe("ok")
  expect((await githooks.state(b)).state).toBe("moved")
  expect(await githooks.ensure(b)).toContain("moved")
  expect((await git.run(["config", "core.hooksPath"], b)).stdout.trim()).toBe(".githooks")
  expect((await githooks.state(a)).state).toBe("ok")
  expect((await githooks.state(b)).state).toBe("ok")
  // the main checkout keeps its absolute path (the records worktree shares it)
  expect((await githooks.state(root)).expected).toBe(join(root, ".githooks").replaceAll("\\", "/"))
})

test("the repo's own .git/hooks run after the scan", async () => {
  const root = await makeOps(tmp.dir)
  await commitAll(root, "init")
  const own = join(root, ".git", "hooks", "pre-commit")
  writeFileSync(own, "#!/bin/sh\necho own hook ran >&2\nexit 1\n", { mode: 0o755 })
  write(join(root, "a.md"), "fine\n")
  const r = await commit(root, "a")
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain("own hook ran")
})

test("scanBranchPush: what a worktree branch adds over its remote", async () => {
  const root = await makeOps(tmp.dir)
  const repo = await makeRepo(tmp.dir, "app", { "a.txt": "a\n" })
  await commitAll(repo, "base")
  const remote = join(tmp.dir, "app.git")
  await git.run(["clone", "-q", "--bare", repo, remote], tmp.dir)
  await git.run(["remote", "add", "origin", remote], repo)
  await git.run(["fetch", "-q", "origin"], repo)
  await git.run(["switch", "-q", "-c", "feature"], repo)
  write(join(repo, "b.txt"), `${TOKEN}\n`)
  await commitAll(repo, "oops")
  const found = await githooks.scanBranchPush(root, repo, "feature")
  expect(found.map((f) => `${f.file}:${f.line}`)).toEqual(["b.txt:1"])
})
