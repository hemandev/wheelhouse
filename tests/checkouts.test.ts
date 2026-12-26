import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { VERSION } from "../src/cli.ts"
import * as checkouts from "../src/lib/checkouts.ts"
import * as dashboard from "../src/lib/dashboard.ts"
import * as git from "../src/lib/git.ts"
import * as records from "../src/lib/records.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

const tmp = useTmp()

test("lists the ops repo, path repos and their worktrees with git state", async () => {
  const dot = await makeRepo(tmp.dir, "dotfiles", { "a.txt": "a\n" })
  await commitAll(dot, "first")
  write(join(dot, "a.txt"), "changed\n")
  write(join(dot, "new.txt"), "n\n")
  await git.run(["worktree", "add", "-q", "-b", "cli-revamp", join(tmp.dir, "dotfiles-cli")], dot)
  const root = await makeOps(tmp.dir, {
    repos: `repos:\n  dotfiles:\n    path: '${dot}'\n    about: machine setup\n  gone:\n    path: '${join(tmp.dir, "nothing")}'\n    about: missing\n`,
  })
  const list = await checkouts.list(root)
  const by = Object.fromEntries(list.map((c) => [c.id, c]))
  expect(Object.keys(by)).toEqual(["ops", "records", "dotfiles", "dotfiles/dotfiles-cli", "gone"])
  expect(by.records).toMatchObject({ kind: "records", branch: "records" })
  expect(by.dotfiles).toMatchObject({
    kind: "repo",
    isGit: true,
    branch: "main",
    changes: 2,
    untracked: 1,
    about: "machine setup",
  })
  expect(by["dotfiles/dotfiles-cli"]).toMatchObject({
    kind: "worktree",
    branch: "cli-revamp",
    changes: 0,
    label: "dotfiles ▸ dotfiles-cli",
  })
  expect(by.gone).toMatchObject({ exists: false, isGit: false })
  expect(by.dotfiles?.lastCommit).toBeGreaterThan(0)
})

test("age formatting", () => {
  const now = 1_000_000_000_000
  expect(checkouts.age(null)).toBe("")
  expect(checkouts.age(now / 1000 - 120, now)).toBe("2m")
  expect(checkouts.age(now / 1000 - 3 * 3600, now)).toBe("3h")
  expect(checkouts.age(now / 1000 - 5 * 86_400, now)).toBe("5d")
})

test("the dashboard carries everything the UI needs", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "workstream", "nas-move", "Move to the NAS")
  const d = await dashboard.build(root)
  expect(d.ops).toMatchObject({ mode: "solo", version: VERSION, isOpsRepo: true })
  expect(d.records[0]).toMatchObject({ slug: "nas-move", kind: "workstream", status: "open", dormant: false })
  expect(d.records[0]?.latestSession).toContain("01-test-start.md")
  expect(d.checkouts[0]?.kind).toBe("ops")
  expect(d.skills.some((s) => s.name === "init" && s.source === "kernel")).toBe(true)
  expect(d.registry.map((r) => r.name)).toContain("grilling")
  expect(d.manual.exists).toBe(true)
  expect(JSON.parse(JSON.stringify(d))).toBeTruthy()
})

test("the dashboard keeps its last build for wh ui, and only for its own ops repo", async () => {
  const root = await makeOps(tmp.dir)
  expect(dashboard.cachedText(root)).toBeNull()
  const d = await dashboard.buildAndCache(root)
  expect(JSON.parse(dashboard.cachedText(root) ?? "{}")).toEqual(JSON.parse(JSON.stringify(d)))
  const other = await makeOps(tmp.dir, { name: "other" })
  write(dashboard.cacheFile(other), readFileSync(dashboard.cacheFile(root), "utf-8"))
  expect(dashboard.cachedText(other)).toBeNull()
})

test("a quick dashboard reuses the last build's git state and reads the rest afresh", async () => {
  const dot = await makeRepo(tmp.dir, "dotfiles", { "a.txt": "a\n" })
  await commitAll(dot, "first")
  const root = await makeOps(tmp.dir, {
    repos: `repos:\n  dotfiles:\n    path: '${dot}'\n    about: machine setup\n`,
  })
  // No last build yet: a quick one reads the git state.
  const first = await dashboard.buildAndCache(root, { quick: true })
  expect(first.checkouts.find((c) => c.id === "dotfiles")?.changes).toBe(0)
  write(join(dot, "a.txt"), "changed\n")
  await records.create(root, "investigation", "slow-ui", "Why the UI is slow")
  const quick = await dashboard.buildAndCache(root, { quick: true })
  expect(quick.checkouts.find((c) => c.id === "dotfiles")?.changes).toBe(0)
  expect(quick.checkoutsAt).toBe(first.checkoutsAt)
  expect(quick.records.map((r) => r.slug)).toContain("slow-ui")
  const full = await dashboard.buildAndCache(root)
  expect(full.checkouts.find((c) => c.id === "dotfiles")?.changes).toBe(1)
  expect(full.checkoutsAt >= quick.checkoutsAt).toBe(true)
})

test("clip cuts long text at a word and marks it", () => {
  expect(dashboard.clip("short", 200)).toBe("short")
  const long = `Turn improvement signals into a ranked triage the user decides on, ${"then fix ".repeat(30)}`
  const c = dashboard.clip(long, 80)
  expect(c.length).toBeLessThanOrEqual(80)
  expect(c.endsWith("…")).toBe(true)
  expect(c).not.toMatch(/\s…$/)
  expect(long.startsWith(c.slice(0, -1))).toBe(true)
})
