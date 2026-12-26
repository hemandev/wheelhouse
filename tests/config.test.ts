import { expect, test } from "bun:test"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ConfigError, Ops } from "../src/lib/config.ts"
import * as manual from "../src/lib/manual.ts"
import { isWithin, relPosix } from "../src/lib/paths.ts"
import { makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()

test("a new ops repo loads with seeded defaults", async () => {
  const root = await makeOps(tmp.dir)
  const cfg = new Ops(root)
  expect(cfg.isOpsRepo).toBe(true)
  expect(cfg.mode).toBe("solo")
  expect(cfg.repos).toEqual([])
  expect(cfg.num("records.dormant_after_days", 0)).toBe(14)
  expect(cfg.get("signals.sink")).toBe("records")
  expect(cfg.checks()).toEqual([])
})

test("config.local.yaml layers on top", async () => {
  const root = await makeOps(tmp.dir)
  writeFileSync(
    join(root, "config.local.yaml"),
    "records:\n  dormant_after_days: 3\nprivacy:\n  never_mention: [Acme]\n",
  )
  const cfg = new Ops(root)
  expect(cfg.num("records.dormant_after_days", 0)).toBe(3)
  expect(cfg.list("privacy.never_mention")).toEqual(["Acme"])
  expect(cfg.get("signals.enabled")).toBe(true)
})

test("repos: path expansion, protect, unknown and later keys", async () => {
  const root = await makeOps(tmp.dir)
  writeFileSync(
    join(root, "repos.yaml"),
    "repos:\n  dot:\n    path: ~/dotfiles\n    about: tools\n    protect: .env, data/\n",
  )
  const [r] = new Ops(root).repos
  expect(r?.path).toBe(join(homedir(), "dotfiles"))
  expect(r?.protect).toEqual([".env", "data/"])
  writeFileSync(join(root, "repos.yaml"), "repos:\n  x:\n    path: a\n    standing: true\n")
  expect(() => new Ops(root)).toThrow("only apply to url: repos")
  writeFileSync(join(root, "repos.yaml"), "repos:\n  x:\n    path: a\n    colour: red\n")
  expect(() => new Ops(root)).toThrow(/unknown keys: colour/)
  writeFileSync(join(root, "repos.yaml"), "repos:\n  x:\n    path: a\n    url: b\n")
  expect(() => new Ops(root)).toThrow(ConfigError)
})

test("secrets are refused, and repoFor picks the deepest", async () => {
  const root = await makeOps(tmp.dir)
  writeFileSync(join(root, "config.local.yaml"), `token: ghp_${"x".repeat(36)}\n`)
  expect(() => new Ops(root)).toThrow(/credential/)
  writeFileSync(join(root, "config.local.yaml"), "")
  writeFileSync(
    join(root, "repos.yaml"),
    `repos:\n  a:\n    path: '${tmp.dir}/a'\n  b:\n    path: '${tmp.dir}/a/b'\n`,
  )
  const cfg = new Ops(root)
  expect(cfg.repoFor(join(tmp.dir, "a", "b", "x"))?.name).toBe("b")
  expect(cfg.repoFor(join(tmp.dir, "a", "x"))?.name).toBe("a")
  expect(cfg.repoFor(join(tmp.dir, "c"))).toBeNull()
})

test("paths through a symlink (macOS /tmp) match their real location", async () => {
  if (process.platform === "win32") return
  const root = await makeOps(tmp.dir)
  const real = join(tmp.dir, "real")
  mkdirSync(join(real, "data"), { recursive: true })
  symlinkSync(real, join(tmp.dir, "link"))
  writeFileSync(
    join(root, "repos.yaml"),
    `repos:\n  r:\n    path: '${join(tmp.dir, "link")}'\n    protect: [data/]\n`,
  )
  const cfg = new Ops(root)
  expect(cfg.repoFor(join(real, "data", "new-file"))?.name).toBe("r")
  expect(isWithin(join(tmp.dir, "link", "x"), real)).toBe(true)
  expect(relPosix(join(real, "data", "x"), join(tmp.dir, "link"))).toBe("data/x")
})

test("checks must be well formed", async () => {
  const root = await makeOps(tmp.dir)
  writeFileSync(join(root, "config.local.yaml"), "checks:\n  - id: a\n    run: 'true'\n  - run: x\n")
  expect(() => new Ops(root).checks()).toThrow(/checks\[1\]/)
})

test("MANUAL.md: tools, In short, placeholder", async () => {
  const root = await makeOps(tmp.dir)
  const seeded = manual.read(root)
  expect(seeded.exists).toBe(true)
  expect(seeded.placeholder).toBe(true)
  expect(seeded.tools).toEqual({})
  write(
    join(root, "MANUAL.md"),
    "---\ntools:\n  chat: Microsoft Teams\n  tracker:\n---\n\n# Manual\n\n## In short\n\nA home server.\nBackups nightly.\n\n## What this is\n\nx\n",
  )
  const m = manual.read(root)
  expect(m.tools).toEqual({ chat: "Microsoft Teams" })
  expect(m.inShort).toBe("A home server.\nBackups nightly.")
  expect(m.placeholder).toBe(false)
})
