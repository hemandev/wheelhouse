import { beforeEach, expect, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { ConfigError, Ops } from "../src/lib/config.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

test("team_only: a gitignored file cannot widen what the team set", () => {
  const cfgYaml = readFileSync(join(root, "config.yaml"), "utf-8")
  write(
    join(root, "config.yaml"),
    `${cfgYaml}
autopost:
  ceiling: 3
team_only: [autopost.ceiling, slack.channels]
`,
  )
  write(join(root, "config.local.yaml"), "autopost:\n  ceiling: 99\nsignals:\n  sink: local\n")
  const cfg = new Ops(root)
  expect(cfg.get("autopost.ceiling")).toBe(3)
  expect(cfg.get("signals.sink")).toBe("local")
  expect(cfg.dropped.local).toEqual(["autopost.ceiling"])
})

test("local_only: per-person keys are not the team's to set; me always is", () => {
  const cfgYaml = readFileSync(join(root, "config.yaml"), "utf-8")
  write(
    join(root, "config.yaml"),
    `${cfgYaml}
me:
  handle: someone-else
local_only: [hobbies]
hobbies:
  chess: team-wide
`,
  )
  write(join(root, "config.local.yaml"), "me:\n  handle: mine\n")
  const cfg = new Ops(root)
  expect(cfg.get("me.handle")).toBe("mine")
  expect(cfg.get("hobbies.chess")).toBeUndefined()
  expect(cfg.dropped.team).toEqual(["hobbies", "me"])
  // The lists themselves come from the team file only: a local team_only changes nothing.
  write(join(root, "config.local.yaml"), "me:\n  handle: mine\nteam_only: [signals.enabled]\n")
  expect(new Ops(root).get("signals.enabled")).toBe(true)
})

test("config.local.yaml must be a regular file of your own, not writable by others", () => {
  if (process.platform === "win32") return
  const f = join(root, "config.local.yaml")
  write(f, "signals:\n  sink: local\n")
  chmodSync(f, 0o664)
  expect(() => new Ops(root)).toThrow("writable by others")
  chmodSync(f, 0o600)
  expect(new Ops(root).get("signals.sink")).toBe("local")
  const other = join(root, "elsewhere.yaml")
  write(other, "signals:\n  sink: local\n")
  rmSync(f)
  try {
    symlinkSync(other, f)
    chmodSync(f, 0o600)
    expect(() => new Ops(root)).toThrow(ConfigError)
  } finally {
    chmodSync(other, 0o600)
  }
})

test("wh config: get, has, keys and dump, for scripts", async () => {
  const cfgYaml = readFileSync(join(root, "config.yaml"), "utf-8")
  write(join(root, "config.yaml"), `${cfgYaml}nested:\n  a:\n    b: 1\n  c: [x, y]\n`)
  write(join(root, "config.local.yaml"), "nested:\n  c: [z]\nme:\n  handle: mine\n")
  const run = async (...args: string[]) => {
    const p = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), "config", ...args], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, WHEELHOUSE_ROOT: root, WHEELHOUSE_NO_SYNC: "1" },
    })
    return { code: await p.exited, out: await new Response(p.stdout).text() }
  }
  expect(await run("get", "records.dormant_after_days")).toEqual({ code: 0, out: "14\n" })
  const map = await run("get", "signals")
  expect(map.code).toBe(0)
  expect(map.out.split("\n").filter(Boolean).toSorted()).toEqual([
    "enabled\ttrue",
    "flush_every_hours\t6",
    "sink\trecords",
  ])
  expect((await run("get", "signals", "--json")).out).toContain('"sink": "records"')
  expect(await run("has", "signals.sink")).toMatchObject({ code: 0 })
  const missing = await run("get", "nope.here")
  expect(missing.code).toBe(3)
  expect(await run("has", "nope.here")).toMatchObject({ code: 1 })
  const keys = await run("keys", "privacy")
  expect(keys.out.split("\n").filter(Boolean).toSorted()).toEqual(["internal_domains", "never_mention"])
  expect(await run("keys", "signals.sink")).toMatchObject({ code: 3 })
  const dump = await run("dump")
  expect(dump.out).toContain("me.handle\tmine")
  expect(dump.out).toContain("nested.a.b\t1")
  expect(dump.out).toContain("nested.c\tz")
})

test("a new ops repo ships the example local config", () => {
  expect(existsSync(join(root, "config.local.example.yaml"))).toBe(true)
  const text = readFileSync(join(root, "config.local.example.yaml"), "utf-8")
  expect(text).toContain("handle: your-name")
})
