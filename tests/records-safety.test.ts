import { expect, setDefaultTimeout, test } from "bun:test"
import { cpSync, existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tryOps } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as githooks from "../src/lib/githooks.ts"
import * as policy from "../src/lib/policy.ts"
import * as records from "../src/lib/records.ts"
import * as sharing from "../src/lib/sharing.ts"
import { commitAll, makeOps, useTmp, write } from "./helpers.ts"

// Real repos, remotes and hooks: slow on Windows.
setDefaultTimeout(90_000)

const tmp = useTmp()
const TOKEN = `ghp_${"b".repeat(36)}`

async function withOrigin(root: string) {
  const origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  await commitAll(root, "init")
  await git.run(["remote", "add", "origin", origin], root)
  await git.run(["push", "-q", "--no-verify", "origin", "main"], root)
  return origin
}

test("records.branch: an existing branch of another name, checked out elsewhere, is mounted at records/", async () => {
  const root = await makeOps(tmp.dir)
  // An older layout: the records branch is called reports and lives at reports/.
  await git.run(["worktree", "remove", "--force", "records"], root)
  await git.run(["branch", "-m", "records", "reports"], root)
  await git.run(["worktree", "add", "-q", "reports", "reports"], root)
  write(
    join(root, "reports", "investigations", "2026-01-01-old", "investigation.md"),
    "---\ntitle: Old\n---\n",
  )
  await git.run(["add", "-A"], join(root, "reports"))
  await git.run(["commit", "-q", "--no-verify", "-m", "old"], join(root, "reports"))
  write(join(root, "config.local.yaml"), "records:\n  branch: reports\n")

  expect(await sharing.mountState(root)).toBe("missing")
  expect(await sharing.mount(root)).toContain("moved the reports worktree")
  expect(await sharing.mountState(root)).toBe("mounted")
  expect(existsSync(join(root, "reports"))).toBe(false)
  expect(records.find(root, "old").title).toBe("Old")

  const origin = await withOrigin(root)
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  const r = await sharing.push(root)
  expect(r.published.length).toBeGreaterThan(0)
  expect((await git.run(["branch", "--list", "reports"], origin)).stdout).toContain("reports")
  expect((await git.run(["branch", "--list", "records"], origin)).stdout.trim()).toBe("")
  // The hook knows the branch by its configured name.
  write(join(root, "records", "notes.md"), "a note\n")
  await git.run(["add", "-A"], join(root, "records"))
  await git.run(["commit", "-q", "--no-verify", "-m", "note"], join(root, "records"))
  const raw = await git.run(["push", "-q", "origin", "HEAD:refs/heads/reports"], join(root, "records"), {
    check: false,
  })
  expect(raw.stderr).toContain("wh record push")
})

test("migrate points at mount when the branch exists already", async () => {
  const root = await makeOps(tmp.dir)
  expect(sharing.migrate(root)).resolves.toEqual(["records are already on their own branch"])
})

test("a lock whose owner is gone is broken at once", async () => {
  const root = await makeOps(tmp.dir)
  const file = join(root, ".cache", "records.lock")
  write(file, "999999")
  const old = new Date(Date.now() - 10_000)
  utimesSync(file, old, old)
  const started = Date.now()
  expect(await sharing.withLock(file, async () => "got it")).toBe("got it")
  expect(Date.now() - started).toBeLessThan(5000)
  expect(existsSync(file)).toBe(false)
})

test("baseline.md is written when session 02 starts, and stays frozen", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "workstream", "nas-move", "Move to the NAS", { summary: "Photos to the NAS" })
  const r = records.find(root, "nas-move")
  writeFileSync(r.main, readFileSync(r.main, "utf-8").replace("- [ ] \n", "- [ ] copy the photos\n"))
  await sharing.autosave(root)
  await records.addSession(root, r, "copy")
  const baseline = join(r.dir, "baseline.md")
  const text = readFileSync(baseline, "utf-8")
  expect(text).toContain("as session 01 left them")
  expect(text).toContain("Photos to the NAS")
  expect(text).toContain("copy the photos")
  expect(await sharing.autosave(root)).toEqual([])

  // Freezing happens once; a later session leaves it.
  await records.addSession(root, r, "verify")
  expect(readFileSync(baseline, "utf-8")).toBe(text)

  writeFileSync(baseline, text.replace("copy the photos", "copy everything"))
  const notes = await sharing.autosave(root)
  expect(notes.join("\n")).toContain("is frozen")
  expect(
    (await git.status(join(root, "records"))).map((e) => e.path).some((p) => p.endsWith("baseline.md")),
  ).toBe(true)
  // The guard refuses the edit before it happens.
  const ctx = new policy.Context(root)
  expect(
    policy.evaluate(ctx, "edit", { filePath: baseline, oldString: "a", newString: "b" }, root).decision,
  ).toBe("deny")
  expect(policy.evaluate(ctx, "bash", { command: `echo x >> ${baseline}` }, root).decision).toBe("deny")
  expect(policy.evaluate(ctx, "read", { filePath: baseline }, root).decision).toBe("allow")
})

test("autosave scans only what a change adds, and checks status: and share:", async () => {
  const root = await makeOps(tmp.dir)
  const { dir } = await records.create(root, "investigation", "disk-full", "Disk full")
  const notes = join(dir, "evidence", "notes.md")
  // A line that only looks like a token, committed before (by hand, or before the marker existed).
  write(notes, `old fixture ${TOKEN}\n`)
  await git.run(["add", "-A"], join(root, "records"))
  await git.run(["commit", "-q", "--no-verify", "-m", "old"], join(root, "records"))
  writeFileSync(notes, `old fixture ${TOKEN}\na new line\n`)
  expect(await sharing.autosave(root)).toEqual([])
  writeFileSync(notes, `old fixture ${TOKEN}\na new line\nand ${TOKEN.replace("b", "c")}\n`)
  const held = (await sharing.autosave(root)).join("\n")
  expect(held).toContain("notes.md:3")
  expect(held).not.toContain("notes.md:1")
  writeFileSync(notes, `old fixture ${TOKEN}\na new line\n`)

  const main = join(dir, "investigation.md")
  writeFileSync(main, readFileSync(main, "utf-8").replace("status: open", "status: finished"))
  expect((await sharing.autosave(root)).join("\n")).toContain("status must be one of")
  writeFileSync(
    main,
    readFileSync(main, "utf-8")
      .replace("status: finished", "status: open")
      .replace(/share: \w+/, "share: maybe"),
  )
  expect((await sharing.autosave(root)).join("\n")).toContain("share must be true or false")
})

test("a file directly under a kind folder is a shared unit, not a private record", async () => {
  expect(sharing.unitOf("investigations/index.html")).toBe("investigations/index.html")
  expect(sharing.unitOf("investigations/2026-01-01-x/sessions/01-a.md")).toBe("investigations/2026-01-01-x")
  const root = await makeOps(tmp.dir)
  const origin = await withOrigin(root)
  write(join(root, "records", "investigations", "index.html"), "<h1>index</h1>\n")
  await sharing.autosave(root)
  const p = await sharing.pending(root)
  expect(p.shared).toContain("investigations/index.html")
  expect(p.private).not.toContain("investigations/index.html")
  await sharing.push(root)
  expect((await git.run(["ls-tree", "-r", "--name-only", "records"], origin)).stdout).toContain(
    "investigations/index.html",
  )
})

test("records.publish_confirm: those units wait for a push someone asked for", async () => {
  const root = await makeOps(tmp.dir)
  write(join(root, "config.local.yaml"), "records:\n  publish_confirm: [.github]\n")
  const origin = await withOrigin(root)
  write(join(root, "records", ".github", "workflows", "site.yml"), "name: site\n")
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  const auto = await sharing.push(root, { auto: true })
  expect(auto.published).not.toContain(".github")
  expect(auto.notes.join("\n")).toContain("waiting for `wh record push`: .github")
  const tree = async () => (await git.run(["ls-tree", "-r", "--name-only", "records"], origin)).stdout
  expect(await tree()).toContain("disk-full")
  expect(await tree()).not.toContain(".github")
  const asked = await sharing.push(root)
  expect(asked.published).toContain(".github")
  expect(await tree()).toContain(".github/workflows/site.yml")
})

test("a standalone clone at records/, in an ops repo copied without .git, is mounted and publishes", async () => {
  const root = await makeOps(tmp.dir)
  const origin = await withOrigin(root)
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  expect((await sharing.push(root)).published.length).toBeGreaterThan(0)

  // A sandbox image: the ops repo's files, no .git, and records/ cloned on its own.
  const box = join(tmp.dir, "box")
  cpSync(root, box, { recursive: true, filter: (src) => !/[\\/](\.git|records)$/.test(src) })
  await git.run(
    ["clone", "-q", "--branch", "records", "--single-branch", origin, join(box, "records")],
    tmp.dir,
  )
  expect(await sharing.mountState(box)).toBe("mounted")
  expect(await sharing.hasRemote(box)).toBe(true)

  await records.create(box, "investigation", "from-the-box", "From the box", { share: true })
  const r = await sharing.push(box)
  expect(r.notes.join("\n")).not.toContain("no remote")
  expect(r.published.some((u) => u.endsWith("from-the-box"))).toBe(true)
  expect((await git.run(["ls-tree", "-r", "--name-only", "records"], origin)).stdout).toContain(
    "from-the-box",
  )
})

test("records.push_timeout sets how long a records push may wait", async () => {
  const root = await makeOps(tmp.dir)
  expect(sharing.pushTimeoutMs(null)).toBe(120_000)
  write(join(root, "config.local.yaml"), "records:\n  push_timeout: 960\n")
  expect(sharing.pushTimeoutMs(tryOps(root))).toBe(960_000)
})

test("the pre-push hook still guards the records branch by its default name", async () => {
  const root = await makeOps(tmp.dir)
  const msg = await githooks.prePush(
    root,
    join(root, "records"),
    "refs/heads/records abc refs/heads/records 0000000\n",
  )
  expect(msg).toContain("wh record push")
})
