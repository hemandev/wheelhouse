import { beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { ConfigError, Ops } from "../src/lib/config.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as hook from "../src/lib/hook.ts"
import * as migrations from "../src/lib/migrations.ts"
import * as paths from "../src/lib/paths.ts"
import { TEMPLATE, commitAll, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
let seed = ""

beforeEach(async () => {
  root = await makeOps(tmp.dir)
  seed = readFileSync(join(root, "config.yaml"), "utf-8")
  await commitAll(root, "init")
})

/** A step as a Bun script under steps/ (portable: the runner uses sh on POSIX, cmd on Windows). */
function step(name: string, body: string) {
  write(join(root, "steps", `${name}.ts`), body)
}

/** A step that logs its id (from WHEELHOUSE_MIGRATION) to ran.txt, prints two lines, and exits `code`. */
function logging(name: string, code = 0, extra = "") {
  step(
    name,
    `import { appendFileSync } from "node:fs"
appendFileSync("ran.txt", process.env.WHEELHOUSE_MIGRATION + " " + (process.env.WHEELHOUSE_ROOT ? "root" : "-") + "\\n")
${extra}
console.log("working on ${name}")
console.log("${name} finished")
if (${code}) { console.error("${name} broke: no records folder"); process.exit(${code}) }
`,
  )
}

function config(yaml: string) {
  writeFileSync(join(root, "config.yaml"), `${seed}\n${yaml}`)
}

const entry = (id: string, why = `why ${id}`, more = "") =>
  `  - id: ${id}\n    run: bun steps/${id}.ts\n    why: ${why}\n${more}`

const ran = () =>
  existsSync(join(root, "ran.txt"))
    ? readFileSync(join(root, "ran.txt"), "utf-8").trim().split("\n").filter(Boolean)
    : []

describe("config", () => {
  test("migrations parse in order, with a default timeout", () => {
    config(
      `migrations:\n${entry("2026-11-switch", "my-ops moved onto wheelhouse")}${entry("b", "b", "    timeout: 5\n")}`,
    )
    expect(new Ops(root).migrations()).toEqual([
      {
        id: "2026-11-switch",
        run: "bun steps/2026-11-switch.ts",
        why: "my-ops moved onto wheelhouse",
        timeout: 60,
      },
      { id: "b", run: "bun steps/b.ts", why: "b", timeout: 5 },
    ])
    config("")
    expect(new Ops(root).migrations()).toEqual([])
  })

  test("a malformed entry is a ConfigError, and a doctor failure, never a crash", async () => {
    const bad: [string, string][] = [
      ["migrations: nope\n", "must be a list"],
      ["migrations:\n  - id: a\n    run: x\n", "needs id, run and why"],
      ["migrations:\n  - id: Bad_Id\n    run: x\n    why: y\n", "lowercase"],
      [`migrations:\n${entry("a")}${entry("a")}`, "used twice"],
      [`migrations:\n${entry("a", "y", "    when: always\n")}`, "unknown keys: when"],
      [`migrations:\n${entry("a", "y", "    timeout: -1\n")}`, "timeout"],
    ]
    for (const [yaml, message] of bad) {
      config(yaml)
      expect(() => new Ops(root).migrations()).toThrow(ConfigError)
      expect(() => new Ops(root).migrations()).toThrow(message)
    }
    const r = await doctor.run(root)
    const c = r.checks.find((x) => x.id === "migrations")
    expect(c?.state).toBe("fail")
    expect(c?.message).toContain("timeout")
    // and the hooks carry on
    const start = await hook.handle("session-start", { session_id: "s", harness: "claude-code" }, root)
    expect(String(start.context)).toContain("wheelhouse brief")
  })
})

describe("running", () => {
  test("in order, with WHEELHOUSE_ROOT and WHEELHOUSE_MIGRATION; a failure stops and is retried next run", async () => {
    logging("a")
    logging("b", 1)
    logging("c")
    config(`migrations:\n${entry("a")}${entry("b")}${entry("c")}`)
    const cfg = new Ops(root)
    expect(migrations.pending(root, cfg).map((m) => m.id)).toEqual(["a", "b", "c"])
    let r = await migrations.run(root, cfg)
    expect(r.busy).toBe(false)
    expect(r.steps.map((s) => [s.id, s.ok])).toEqual([
      ["a", true],
      ["b", false],
    ])
    expect(r.steps[0]?.output).toEqual(["working on a", "a finished"])
    expect(r.steps[1]?.output[0]).toBe("b broke: no records folder")
    expect(r.steps[1]?.exit).toBe(1)
    expect(r.pending).toEqual(["b", "c"])
    expect(ran()).toEqual(["a root", "b root"])
    const state = migrations.readState(root)
    expect(state.a?.ok).toBe(true)
    expect(state.a?.done_at).toBeTruthy()
    expect(state.b).toMatchObject({ ok: false, tries: 1 })
    expect(state.b?.failed_at).toBeTruthy()
    expect(state.b?.output?.[0]).toBe("b broke: no records folder")
    // fixed: the next run picks up where it stopped, and never runs a again
    logging("b")
    r = await migrations.run(root, cfg)
    expect(r.steps.map((s) => s.id)).toEqual(["b", "c"])
    expect(r.pending).toEqual([])
    expect(ran()).toEqual(["a root", "b root", "b root", "c root"])
    expect(migrations.readState(root).b?.tries).toBe(2)
    expect((await migrations.run(root, cfg)).steps).toEqual([])
  })

  test("a failure's output is redacted before it is kept", async () => {
    step("leaky", 'console.error("token ghp_" + "a".repeat(36) + " was refused"); process.exit(2)\n')
    config(`migrations:\n${entry("leaky")}`)
    await migrations.run(root, new Ops(root))
    const kept = JSON.stringify(migrations.readState(root))
    expect(kept).not.toContain("a".repeat(36))
    expect(kept).toContain("was refused")
  })

  test("the budget: a step not reached stays pending, one killed at the budget is stopped, not failed", async () => {
    step("slow", "await Bun.sleep(1200)\nconsole.log('slow done')\n")
    logging("next")
    config(`migrations:\n${entry("slow")}${entry("next")}`)
    const cfg = new Ops(root)
    // slow finishes inside 1.8 s; under a second is left, so next is not started
    let r = await migrations.run(root, cfg, { budgetMs: 1800 })
    expect(r.steps.map((s) => [s.id, s.ok])).toEqual([["slow", true]])
    expect(r.pending).toEqual(["next"])
    expect(migrations.readState(root).next).toBeUndefined()

    step("stuck", "await Bun.sleep(20000)\n")
    config(`migrations:\n${entry("stuck")}${entry("next")}`)
    const t0 = Date.now()
    r = await migrations.run(root, new Ops(root), { budgetMs: 1500 })
    expect(Date.now() - t0).toBeLessThan(8000)
    expect(r.steps[0]).toMatchObject({ id: "stuck", ok: false, stopped: true, timedOut: true })
    const s = migrations.readState(root).stuck
    expect(s?.stopped_at).toBeTruthy()
    expect(s?.failed_at).toBeUndefined()
    expect(r.pending).toEqual(["stuck", "next"])
    // its own timeout is a failure
    config(`migrations:\n${entry("stuck", "stuck", "    timeout: 1\n")}`)
    r = await migrations.run(root, new Ops(root))
    expect(r.steps[0]).toMatchObject({ ok: false, stopped: false, timedOut: true })
    expect(migrations.readState(root).stuck?.output?.[0]).toBe("timed out after 1 s")
  })

  test("the lock: held by a live process returns busy at once; a dead owner's lock is broken", async () => {
    logging("a")
    config(`migrations:\n${entry("a")}`)
    const lock = join(paths.cacheDir(root), "migrations.lock")
    writeFileSync(lock, String(process.pid))
    const t0 = Date.now()
    const r = await migrations.run(root, new Ops(root))
    expect(r).toEqual({ busy: true, steps: [], pending: ["a"] })
    expect(Date.now() - t0).toBeLessThan(500)
    expect(ran()).toEqual([])
    writeFileSync(lock, "999999999")
    expect((await migrations.run(root, new Ops(root))).pending).toEqual([])
    expect(existsSync(lock)).toBe(false)
  })

  test.skipIf(process.platform === "win32")(
    "a `bun ...` step runs when the hook's PATH lacks bun (the launcher found it elsewhere)",
    async () => {
      logging("a")
      config(`migrations:\n${entry("a")}`)
      const saved = process.env.PATH
      process.env.PATH = "/usr/bin:/bin"
      try {
        const r = await migrations.run(root, new Ops(root))
        expect(r.steps[0]).toMatchObject({ ok: true })
      } finally {
        process.env.PATH = saved
      }
      expect(ran()).toEqual(["a root"])
    },
  )

  test("withBunOnPath puts the running bun's folder first, once, keeping the key's case", () => {
    const bun = join("/opt", "bun", "bin", "bun")
    const dir = join("/opt", "bun", "bin")
    const d = paths.withBunOnPath
    expect(d({ PATH: "/usr/bin" }, bun).PATH).toBe([dir, "/usr/bin"].join(delimiter))
    expect(d({ PATH: [dir, "/usr/bin"].join(delimiter) }, bun).PATH).toBe([dir, "/usr/bin"].join(delimiter))
    expect(d({ Path: "C" }, bun)).toEqual({ Path: [dir, "C"].join(delimiter) })
    expect(d({}, bun).PATH).toBe(dir)
    expect(d({ PATH: "/x" }, null).PATH).toBe("/x")
  })
})

describe("hooks", () => {
  const run = (event: string, payload: hook.Payload) =>
    hook.handle(event, { harness: "claude-code", ...payload }, root)

  test("session-start runs them first and says so once; the brief follows", async () => {
    logging("a")
    config(`migrations:\n${entry("a", "my-ops moved onto wheelhouse")}`)
    const r = await run("session-start", { session_id: "s1" })
    const ctx = String(r.context)
    expect(ctx.startsWith("One-time setup (my-ops moved onto wheelhouse): done — a finished")).toBe(true)
    expect(ctx).toContain("wheelhouse brief")
    expect(String((await run("prompt", { session_id: "s1", prompt: "hi" })).context ?? "")).not.toContain(
      "One-time setup",
    )
    expect(ran()).toEqual(["a root"])
  })

  test("a failing step: told once per session, retried at the next session start, not on every tool call", async () => {
    logging("a", 1)
    config(`migrations:\n${entry("a", "my-ops moved onto wheelhouse")}`)
    let ctx = String((await run("session-start", { session_id: "s1" })).context)
    expect(ctx).toContain(
      "One-time setup (my-ops moved onto wheelhouse): failed — a broke: no records folder; run `wh migrate` to see why and retry.",
    )
    // tool calls in the same session do not run it again
    await run("pre-tool", { session_id: "s1", tool: "Read", input: { file_path: join(root, "x") } })
    await run("post-tool", { session_id: "s1", tool: "Read", input: {} })
    expect(ran()).toHaveLength(1)
    // the same session starting again retries it, without repeating the same news
    ctx = String((await run("session-start", { session_id: "s1" })).context)
    expect(ran()).toHaveLength(2)
    expect(ctx).not.toContain("One-time setup")
    // a new session hears it; once fixed, the next start says done
    expect(String((await run("session-start", { session_id: "s2" })).context)).toContain("failed —")
    logging("a")
    ctx = String((await run("session-start", { session_id: "s3" })).context)
    expect(ctx).toContain("One-time setup (my-ops moved onto wheelhouse): done — a finished")
    expect(migrations.readState(root).a?.tries).toBe(4)
  })

  test("a step that arrives mid-session (a git pull) runs on the next event; the note waits for the prompt", async () => {
    await run("session-start", { session_id: "s1" })
    logging("late")
    config(`migrations:\n${entry("late", "records moved")}`)
    const pre = await run("pre-tool", {
      session_id: "s1",
      tool: "Bash",
      input: { command: "git push --force" },
    })
    // the event's own work still happens
    expect(pre.decision).toBe("deny")
    expect(ran()).toEqual(["late root"])
    const ctx = String((await run("prompt", { session_id: "s1", prompt: "hi" })).context)
    expect(ctx).toContain("One-time setup (records moved): done — late finished")
  })

  test("another session running them: still running, said once; subagents never run them", async () => {
    logging("a")
    config(`migrations:\n${entry("a", "records moved")}`)
    expect(await run("prompt", { session_id: "c", child: true, prompt: "x" })).toEqual({})
    await run("pre-tool", { session_id: "c", child: true, parent_session_id: "p", tool: "Read", input: {} })
    expect(ran()).toEqual([])
    writeFileSync(join(paths.cacheDir(root), "migrations.lock"), String(process.pid))
    let ctx = String((await run("prompt", { session_id: "s1", prompt: "hi" })).context)
    expect(ctx).toContain("One-time setup (records moved): still running in another session.")
    ctx = String((await run("prompt", { session_id: "s1", prompt: "hi" })).context ?? "")
    expect(ctx).not.toContain("still running")
  })

  test("budgets stay inside each harness's hook limit", () => {
    expect(hook.migrationBudget("session-start", "claude-code")).toBe(20_000)
    expect(hook.migrationBudget("pre-tool", "claude-code")).toBe(8_000)
    expect(hook.migrationBudget("session-start", "opencode")).toBeLessThan(20_000)
    expect(hook.migrationBudget("pre-tool", "opencode")).toBeLessThan(5_000)
  })
})

describe("wh migrate and doctor", () => {
  const CLI = join(TEMPLATE, "src", "cli.ts")
  async function wh(args: string[]) {
    const proc = Bun.spawn(["bun", CLI, ...args], {
      env: { ...process.env, WHEELHOUSE_ROOT: root },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return { out, code }
  }

  test("--list, a failed run exits 1, a finished one 0, extra words are usage", async () => {
    logging("a")
    logging("b", 1)
    config(`migrations:\n${entry("a", "records moved")}${entry("b", "mirrors re-homed")}`)
    let r = await wh(["migrate", "--list"])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/a\s+pending\s+records moved/)
    r = await wh(["migrate"])
    expect(r.code).toBe(1)
    expect(r.out).toContain("a: done — a finished")
    expect(r.out).toContain("b: failed (exit 1)")
    expect(r.out).toContain("  b broke: no records folder")
    r = await wh(["migrate", "--list", "--json"])
    const listed = JSON.parse(r.out)
    expect(listed.map((x: { id: string; state: { ok: boolean } }) => [x.id, x.state.ok])).toEqual([
      ["a", true],
      ["b", false],
    ])
    expect((await wh(["migrate", "--list"])).out).toMatch(/b\s+failed .*\(1 try\): b broke/)
    logging("b")
    r = await wh(["migrate"])
    expect(r.code).toBe(0)
    expect(r.out).toContain("b: done")
    expect((await wh(["migrate"])).out).toContain("nothing to do")
    expect((await wh(["migrate", "now"])).code).toBe(2)
  })

  test("doctor: pending warns, failed fails, --fix runs them", async () => {
    writeFileSync(join(root, "skills.yaml"), "skills: {}\n")
    logging("a", 1)
    logging("b")
    config(`migrations:\n${entry("a", "records moved")}${entry("b", "mirrors re-homed")}`)
    const byId = (r: doctor.Report) => Object.fromEntries(r.checks.map((c) => [c.id, c]))
    let c = byId(await doctor.run(root))
    expect(c["migration.a"]).toMatchObject({
      state: "warn",
      message: "a pending: records moved",
      fix: "wh migrate",
    })
    await migrations.run(root, new Ops(root))
    c = byId(await doctor.run(root))
    expect(c["migration.a"]).toMatchObject({ state: "fail", message: "a failed: a broke: no records folder" })
    expect(c["migration.b"]?.state).toBe("warn")
    logging("a")
    const fixed = await doctor.run(root, { fix: true })
    expect(fixed.fixed.filter((x) => x.includes("one-time"))).toEqual([
      "ran the one-time step a",
      "ran the one-time step b",
    ])
    c = byId(fixed)
    expect(c["migration.a"]).toBeUndefined()
    expect(c.migrations?.state).toBe("ok")
  })
})
