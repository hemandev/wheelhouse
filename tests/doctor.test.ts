import { beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as doctor from "../src/lib/doctor.ts"
import * as hook from "../src/lib/hook.ts"
import * as ui from "../src/lib/ui.ts"
import { commitAll, makeOps, makeRepo, reposYaml, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""

beforeEach(async () => {
  root = await makeOps(tmp.dir)
  writeFileSync(join(root, "skills.yaml"), "skills: {}\n")
  await commitAll(root, "init")
})

const byId = (r: doctor.Report) => Object.fromEntries(r.checks.map((c) => [c.id, c]))

test("a fresh ops repo: no failures; nudges for the manual and hooks", async () => {
  const r = await doctor.run(root)
  expect(r.counts.fail).toBe(0)
  const c = byId(r)
  expect(c.kernel?.state).toBe("ok")
  expect(c.manual?.state).toBe("warn")
  expect(c.heartbeat?.state).toBe("warn")
  expect(c.gitignore?.state).toBe("ok")
  expect(existsSync(join(root, ".cache", "doctor.json"))).toBe(true)
  expect(doctor.healthLine(root)).toContain("warnings")
})

test("hook heartbeat, edited kernel files, broken config", async () => {
  await hook.handle("prompt", { session_id: "s", harness: "opencode", prompt: "hi" }, root)
  const cli = join(root, "src", "cli.ts")
  writeFileSync(cli, `${readFileSync(cli, "utf-8")}\n// mine\n`)
  let c = byId(await doctor.run(root))
  expect(c["heartbeat.opencode"]?.state).toBe("ok")
  expect(c.kernel?.state).toBe("info")
  writeFileSync(join(root, "repos.yaml"), "repos:\n  x: [1\n")
  c = byId(await doctor.run(root))
  expect(c.config?.state).toBe("fail")
})

test("--fix adds missing .gitignore lines", async () => {
  writeFileSync(join(root, ".gitignore"), ".cache/\n")
  let r = await doctor.run(root)
  expect(byId(r).gitignore?.state).toBe("warn")
  r = await doctor.run(root, { fix: true })
  expect(r.fixed.join(",")).toContain(".gitignore")
  expect(readFileSync(join(root, ".gitignore"), "utf-8")).toContain("config.local.yaml")
})

test("repos, skills with requirements, local checks, context", async () => {
  const repo = await makeRepo(tmp.dir, "homeserver")
  writeFileSync(
    join(root, "repos.yaml"),
    `${reposYaml("homeserver", repo, "stacks")}  missing:\n    path: '${join(tmp.dir, "nope")}'\n    about: gone\n`,
  )
  write(
    join(root, ".agents", "skills", "tele", "SKILL.md"),
    "---\nname: tele\ndescription: Telemetry.\nmetadata:\n  wheelhouse:\n    provides: telemetry\n    requires: [bin:not-a-real-binary-xyz]\n---\n",
  )
  writeFileSync(
    join(root, "config.local.yaml"),
    "checks:\n  - id: passes\n    run: git --version\n  - id: fails\n    run: git not-a-command\n    fix: do the thing\n",
  )
  write(
    join(root, "MANUAL.md"),
    "---\ntools:\n  telemetry: Grafana\n  chat: Some Chat Thing\n---\n\n## In short\n\nA home server.\n",
  )
  const c = byId(await doctor.run(root))
  expect(c.homeserver?.state).toBe("ok")
  expect(c.missing?.state).toBe("fail")
  expect(c["requires.tele"]?.message).toContain("bin:not-a-real-binary-xyz")
  expect(c.passes?.state).toBe("ok")
  expect(c.fails).toMatchObject({ state: "warn", fix: "do the thing" })
  expect(c.manual?.state).toBe("ok")
  expect(c.tools?.message).toContain("1 of 2")
  expect(c.tools?.message).toContain("chat (Some Chat Thing)")
})

test("new skills are noticed once", async () => {
  await doctor.run(root)
  write(
    join(root, ".agents", "skills", "brand-new", "SKILL.md"),
    "---\nname: brand-new\ndescription: New.\n---\n",
  )
  expect(byId(await doctor.run(root))["new.brand-new"]?.state).toBe("info")
  expect(byId(await doctor.run(root))["new.brand-new"]).toBeUndefined()
})

test("UI dependencies installed from another bun.lock are stale until reinstalled", async () => {
  expect(ui.depsState(root)).toBe("missing")
  mkdirSync(join(root, "ui", "node_modules"))
  expect(ui.depsState(root)).toBe("stale")
  expect(byId(await doctor.run(root))["ui-deps"]?.state).toBe("warn")
  ui.markInstalled(root)
  expect(ui.depsState(root)).toBe("ok")
  expect(byId(await doctor.run(root))["ui-deps"]).toBeUndefined()
  const lock = join(root, "ui", "bun.lock")
  writeFileSync(lock, `${readFileSync(lock, "utf-8")}\n`)
  expect(ui.depsState(root)).toBe("stale")
})
