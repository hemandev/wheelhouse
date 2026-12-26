import { beforeEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as records from "../src/lib/records.ts"
import * as recipes from "../src/lib/recipes.ts"
import * as signals from "../src/lib/signals.ts"
import { makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

/** A recipe with a shell command for a harness: the command's last line is the run's summary. */
async function make(opts: { slug?: string; schedule?: string; command?: string; ifMissed?: string } = {}) {
  const slug = opts.slug ?? "alert-triage"
  await records.create(root, "recipe", slug, "Triage overnight alerts", {
    summary: "What is new since the last run",
  })
  const rec = records.find(root, slug)
  recipes.writeFrontMatter(rec, "schedule", opts.schedule ?? "manual")
  recipes.writeFrontMatter(rec, "harness", "command")
  recipes.writeFrontMatter(rec, "command", opts.command ?? "echo nothing new")
  if (opts.ifMissed) recipes.writeFrontMatter(rec, "if_missed", opts.ifMissed)
  // replace the template's Prompt placeholder, not append a second Prompt section

  write(
    rec.main,
    readFileSync(rec.main, "utf-8").replace(
      /## Prompt\n\n[\s\S]*?(?=\n## Follow-ups)/,
      "## Prompt\n\nReport what is new.",
    ),
  )
  return records.find(root, slug)
}

const at = (day: string, hm: string) => new Date(`2026-11-${day}T${hm}:00`)

test("schedules parse, and only the known forms fire", () => {
  expect(recipes.parseSchedule("daily 09:00")).toEqual({ kind: "daily", at: "09:00" })
  expect(recipes.parseSchedule("weekdays 9:05")).toEqual({ kind: "weekdays", at: "09:05" })
  expect(recipes.parseSchedule("every 30m")).toEqual({ kind: "interval", minutes: 30 })
  expect(recipes.parseSchedule("every 2h")).toEqual({ kind: "interval", minutes: 120 })
  expect(recipes.parseSchedule("manual")).toEqual({ kind: "manual" })
  expect(recipes.parseSchedule("sometime")).toEqual({ kind: "manual" })
  expect(recipes.parseSchedule(undefined)).toEqual({ kind: "manual" })
})

test("due: at its minute, not before, not twice a day, not on weekends, not after a missed window", async () => {
  const rec = await make({ slug: "daily-nine", schedule: "daily 09:00" })
  expect(recipes.isDue(rec, at("19", "08:59"))).toBe(false)
  expect(recipes.isDue(rec, at("19", "09:00"))).toBe(true)
  // the default skips a missed 09:00
  expect(recipes.isDue(rec, at("19", "11:00"))).toBe(false)
  const forgiving = await make({ slug: "forgiving", schedule: "daily 09:00", ifMissed: "run" })
  expect(recipes.isDue(forgiving, at("19", "15:00"))).toBe(true)
  const weekdays = await make({ slug: "weekdays-nine", schedule: "weekdays 09:00" })
  // a Saturday
  expect(recipes.isDue(weekdays, at("21", "09:30"))).toBe(false)
  const hourly = await make({ slug: "half-hourly", schedule: "every 30m" })
  expect(recipes.isDue(hourly, at("19", "10:00"))).toBe(true)
  const manual = await make({})
  expect(recipes.isDue(manual, at("19", "10:00"))).toBe(false)
})

test("a run: the command's last line becomes the summary, the state and a session record it", async () => {
  const rec = await make({ command: "echo two new alerts, both stale" })
  const r = await recipes.run(root, "alert-triage", { now: at("19", "09:05") })
  expect(r.ok).toBe(true)
  expect(r.summary).toBe("two new alerts, both stale")
  const state = recipes.readState(records.find(root, "alert-triage"))
  expect(state.runs).toBe(1)
  expect(String(state.last_run)).toContain("2026-11-19")
  expect(String(state.last_summary)).toBe("two new alerts, both stale")
  // once a day: the same day's due check stays quiet

  expect(recipes.isDue(records.find(root, "alert-triage"), at("19", "10:00"))).toBe(false)
  expect(existsSync(join(rec.dir, "sessions"))).toBe(true)
  const body = readFileSync(r.session, "utf-8")
  expect(body).toContain("two new alerts, both stale")
  expect(body).toContain("## Hand-off")
})

test("a failed run records its exit, files a signal, and shows in health", async () => {
  await make({ command: "echo 'still broken'; exit 3" })
  const r = await recipes.run(root, "alert-triage")
  expect(r.ok).toBe(false)
  expect(r.exit).toBe(3)
  const h = recipes.health(root, new Ops(root)).find((x) => x.slug === "alert-triage")
  expect(h?.lastExit).toBe(3)
  const line = signals.loadAll(root).find((s) => s.target === "script:recipe alert-triage")
  expect(line?.category).toBe("failure")
  expect(line?.source).toBe("probe")
})

test("a test run pins the fingerprint and changes nothing the next run sees", async () => {
  const rec = await make({ schedule: "daily 09:00" })
  const t = await recipes.run(root, "alert-triage", { test: true })
  expect(t.ok).toBe(true)
  // a test leaves the memory alone
  expect(existsSync(join(rec.dir, "state.yaml"))).toBe(false)
  expect(readFileSync(r2(rec), "utf-8")).toContain("fingerprint:")
  // after any change, a plain run refuses; a due check skips it

  write(rec.main, `${readFileSync(rec.main, "utf-8")}and one more word\n`)
  expect(recipes.run(root, "alert-triage")).rejects.toThrow("changed since its last test")
  expect(recipes.scheduledOk(root, new Ops(root))).toEqual([])
  // retest, and it may fire again

  await recipes.run(root, "alert-triage", { test: true })
  expect(recipes.scheduledOk(root, new Ops(root)).map((x) => x.slug)).toEqual(["alert-triage"])
})

test("runDue fires only tested recipes that are due, once each", async () => {
  await make({ slug: "alert-triage", schedule: "daily 09:00" })
  // never tested
  expect((await recipes.runDue(root, at("19", "09:30"))).length).toBe(0)
  await recipes.run(root, "alert-triage", { test: true })
  const due = await recipes.runDue(root, at("19", "09:30"))
  expect(due.map((d) => d.slug)).toEqual(["alert-triage"])
  expect(due[0]?.ok).toBe(true)
  // the run happened: the same day does not fire again

  expect(await recipes.runDue(root, at("19", "12:00"))).toEqual([])
})

test("an unparsable state is a health problem, and the memory survives it", async () => {
  const rec = await make({ schedule: "daily 09:00" })
  await recipes.run(root, "alert-triage")
  writeFileSync(recipes.stateFile(rec), "seen: [broken\n")
  const h = recipes.health(root, new Ops(root)).find((x) => x.slug === "alert-triage")
  expect(h?.problem).toContain("does not parse")
  // a new day still fires
  expect(recipes.isDue(records.find(root, "alert-triage"), at("20", "09:05"))).toBe(true)
})

test("the prompt carries the recipe, the memory and the rules", async () => {
  const rec = await make()
  const prompt = recipes.buildPrompt(rec, {
    last_run: "2026-11-18T09:00:00Z",
    last_summary: "one stale alert",
    seen: ["alert-123", "alert-456"],
  })
  expect(prompt).toContain("Report what is new.")
  expect(prompt).toContain("one stale alert")
  expect(prompt).toContain("alert-123, alert-456")
  expect(prompt).toContain("unattended")
})

function r2(rec: records.Rec): string {
  return rec.main
}

test("the timer is loaded after it is written, and a failed load says so (macOS)", async () => {
  if (process.platform !== "darwin") return
  const home = mkdtempSync(join(tmpdir(), "home-"))
  const calls: string[][] = []
  let loadOk = true
  const run = async (argv: string[]) => {
    calls.push(argv)
    return { ok: argv[1] === "load" ? loadOk : false, out: argv[1] === "load" && !loadOk ? "boom" : "" }
  }
  try {
    const ok = await recipes.installTimer(root, { home, run })
    expect(calls.map((c) => c.slice(0, 3).join(" "))).toEqual([
      expect.stringMatching(/^launchctl unload /),
      "launchctl load -w",
    ])
    expect(calls[1]?.[3]).toStartWith(join(home, "Library", "LaunchAgents"))
    expect(existsSync(calls[1]?.[3] ?? "")).toBe(true)
    expect(ok).toContain("launchctl: loaded")
    loadOk = false
    const failed = await recipes.installTimer(root, { home, run })
    expect(failed.find((l) => l.startsWith(recipes.TIMER_FAILED))).toContain("boom")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the timer: one content-free entry, printed from a sandbox, installable once", async () => {
  if (process.platform !== "darwin") return
  await make({ slug: "alert-triage", schedule: "daily 09:00" })
  await recipes.run(root, "alert-triage", { test: true })
  // print mode: the plist and the one command, never installed from here
  const text = (await recipes.installTimer(root, { print: true })).join("\n")
  expect(text).toContain("com.wheelhouse.recipes.")
  expect(text).toContain("<string>recipe</string>")
  expect(text).toContain("<string>due</string>")
  expect(text).toContain("<key>StartInterval</key><integer>300</integer>")
  expect(text).toContain("launchctl load")
  expect(await recipes.timerInstalled(root)).toBe(false)
  // a sandboxed session never installs, whatever the flags say
  process.env.SANDBOX_RUNTIME = "1"
  try {
    const forced = await recipes.installTimer(root)
    expect(forced.join("\n")).toContain("inside a sandbox")
    expect(await recipes.timerInstalled(root)).toBe(false)
  } finally {
    delete process.env.SANDBOX_RUNTIME
  }
})

test("local overrides: the same recipe at a different time on this machine, off with one key", async () => {
  await make({ slug: "alert-triage", schedule: "daily 09:00" })
  const rec = records.find(root, "alert-triage")
  // a config override (team or local file) moves the schedule for this machine
  write(join(root, "config.local.yaml"), "recipes:\n  alert-triage:\n    schedule: every 30m\n")
  expect(recipes.scheduleOf(new Ops(root), rec).kind).toBe("interval")
  expect(recipes.isDue(rec, at("19", "10:00"), new Ops(root))).toBe(true)
  expect(recipes.enabledOf(new Ops(root), rec)).toBe(true)
  // enable/disable writes the local file without touching the record
  recipes.setEnabled(root, "alert-triage", false)
  expect(readFileSync(join(root, "config.local.yaml"), "utf-8")).toContain("enabled: false")
  const off = new Ops(root)
  expect(recipes.enabledOf(off, rec)).toBe(false)
  expect(recipes.isDue(rec, at("19", "10:00"), off)).toBe(false)
  expect(recipes.health(root, off)[0]?.problem).toContain("disabled here")
  expect(readFileSync(rec.main, "utf-8")).not.toContain("enabled")
  // and back on, in the same file, one line changed
  recipes.setEnabled(root, "alert-triage", true)
  expect(readFileSync(join(root, "config.local.yaml"), "utf-8")).toContain("enabled: true")
  expect(recipes.enabledOf(new Ops(root), rec)).toBe(true)
})

test("a built-in recipe: housekeeping, every 24h, never scheduled until tested", async () => {
  const builtin = recipes.BUILTINS.housekeeping as {
    title: string
    summary: string
    front: Record<string, string>
  }
  expect(builtin.front.schedule).toBe("every 24h")
  await records.create(root, "recipe", "housekeeping", builtin.title, { summary: builtin.summary })
  const rec = records.find(root, "housekeeping")
  for (const [key, value] of Object.entries(builtin.front)) recipes.writeFrontMatter(rec, key, value)
  const fresh = records.find(root, "housekeeping")
  // never tested: no scheduled run may fire it
  expect(recipes.scheduledOk(root, new Ops(root))).toEqual([])
  expect(recipes.parseSchedule(String(fresh.meta.schedule)).kind).toBe("interval")
})

// ---- gates, the run's environment, the model ------------------------------------------------------------------

const ENV_KEYS = [
  "WHEELHOUSE_ROOT",
  "WHEELHOUSE_UNATTENDED",
  "WHEELHOUSE_RECIPE",
  "WHEELHOUSE_RECIPE_MODE",
  "WHEELHOUSE_RECIPE_RUN_ID",
]

/** A Bun script that saves the run's environment as `<who>-<mode>.json`, then prints `lines` and exits `code`. */
function envScript(who: string, lines: string[], code = 0, readStdin = false) {
  write(
    join(root, `${who}.ts`),
    `import { writeFileSync } from "node:fs"
const env = Object.fromEntries(${JSON.stringify(ENV_KEYS)}.map((k) => [k, process.env[k] ?? null]))
writeFileSync("${who}-" + process.env.WHEELHOUSE_RECIPE_MODE + ".json", JSON.stringify(env))
${readStdin ? `writeFileSync("prompt-" + process.env.WHEELHOUSE_RECIPE_MODE + ".txt", await Bun.stdin.text())` : ""}
for (const l of ${JSON.stringify(lines)}) console.log(l)
process.exit(${code})
`,
  )
}

const seenEnv = (who: string, mode: string) =>
  JSON.parse(readFileSync(join(root, `${who}-${mode}.json`), "utf-8")) as Record<string, string | null>

/** A daily recipe whose command is the job script, gated by the gate script. */
async function gated(gate: { lines: string[]; code: number }) {
  envScript("gate", gate.lines, gate.code)
  envScript("job", ["job done"], 0, true)
  const rec = await make({ schedule: "daily 09:00", command: "bun job.ts" })
  recipes.writeFrontMatter(rec, "gate", "bun gate.ts")
  return records.find(root, rec.slug)
}

test("a gate that passes: the run goes ahead, with the gate's stdout in its prompt", async () => {
  await gated({ lines: ["on call this week", "2 open alerts: a-1, a-2"], code: 0 })
  const r = await recipes.run(root, "alert-triage", { now: at("19", "09:05") })
  expect(r).toMatchObject({ ok: true, summary: "job done" })
  const prompt = readFileSync(join(root, "prompt-run.txt"), "utf-8")
  expect(prompt).toContain("## From the gate")
  expect(prompt).toContain("2 open alerts: a-1, a-2")
  expect(prompt.indexOf("Report what is new.")).toBeLessThan(prompt.indexOf("## From the gate"))
  expect(recipes.readState(records.find(root, "alert-triage")).runs).toBe(1)
})

test("a gate that skips (exit 3): no run, no failure, still due, the reason in health", async () => {
  const rec = await gated({ lines: ["not on call today"], code: 3 })
  const sessions = () => readdirSync(join(rec.dir, "sessions")).length
  const before = sessions()
  const r = await recipes.run(root, "alert-triage", { now: at("19", "09:05") })
  expect(r).toMatchObject({ ok: true, skipped: true, exit: 3, summary: "not on call today", session: "" })
  expect(existsSync(join(root, "job-run.json"))).toBe(false)
  expect(existsSync(recipes.stateFile(rec))).toBe(false)
  expect(sessions()).toBe(before)
  expect(signals.loadAll(root).some((s) => s.target === "script:recipe alert-triage")).toBe(false)
  // once a day and the run lock are untouched: the next check the same hour tries again
  expect(recipes.isDue(records.find(root, "alert-triage"), at("19", "09:10"))).toBe(true)
  expect(existsSync(join(root, ".cache", "recipe-alert-triage.lock"))).toBe(false)
  const h = recipes.health(root, new Ops(root))[0]
  expect(h?.gate).toBe("bun gate.ts")
  expect(h?.lastSkip?.reason).toBe("not on call today")
  expect(h?.lastSkip?.at).toContain("2026-11-19")
  // the timer's path: a tested recipe skipped by its gate is reported as skipped, and stays due
  await recipes.run(root, "alert-triage", { test: true, force: true })
  const due = await recipes.runDue(root, at("19", "09:20"))
  expect(due).toEqual([{ slug: "alert-triage", ok: true, summary: "not on call today", skipped: true }])
  expect(recipes.isDue(records.find(root, "alert-triage"), at("19", "09:25"))).toBe(true)
  // a later run hides the old skip
  envScript("gate", ["on call"], 0)
  await recipes.run(root, "alert-triage", { now: new Date(Date.now() + 60_000) })
  expect(recipes.health(root, new Ops(root))[0]?.lastSkip).toBeNull()
})

test("a gate that fails: a failed run with the gate's output; the job never starts", async () => {
  await gated({ lines: ["cannot reach the pager"], code: 1 })
  const r = await recipes.run(root, "alert-triage", { now: at("19", "09:05") })
  expect(r.ok).toBe(false)
  expect(r.exit).toBe(1)
  expect(r.summary).toBe("gate exited 1: cannot reach the pager")
  expect(existsSync(join(root, "job-run.json"))).toBe(false)
  expect(readFileSync(r.session, "utf-8")).toContain("gate exited 1")
  expect(recipes.readState(records.find(root, "alert-triage")).last_exit).toBe(1)
  expect(signals.loadAll(root).find((s) => s.target === "script:recipe alert-triage")?.category).toBe(
    "failure",
  )
})

test("--force skips the gate; test pins the fingerprint only when the gate passed or --force", async () => {
  await gated({ lines: ["not on call today"], code: 3 })
  const forced = await recipes.run(root, "alert-triage", { force: true })
  expect(forced).toMatchObject({ ok: true, summary: "job done" })
  expect(existsSync(join(root, "gate-run.json"))).toBe(false)
  // a skipped test is reported, not an error, and pins nothing
  const t = await recipes.run(root, "alert-triage", { test: true })
  expect(t.skipped).toBe(true)
  expect(String(records.find(root, "alert-triage").meta.fingerprint ?? "")).toBe("")
  expect(recipes.scheduledOk(root, new Ops(root))).toEqual([])
  // the gate passes: the test runs and pins
  envScript("gate", ["on call"], 0)
  expect((await recipes.run(root, "alert-triage", { test: true })).ok).toBe(true)
  expect(recipes.scheduledOk(root, new Ops(root)).map((x) => x.slug)).toEqual(["alert-triage"])
})

test("the gate is recipe text: changing it changes the fingerprint", async () => {
  const rec = await gated({ lines: ["ok"], code: 0 })
  const before = recipes.fingerprint(root, rec, new Ops(root))
  recipes.writeFrontMatter(rec, "gate", "bun gate.ts --hourly")
  expect(recipes.fingerprint(root, records.find(root, "alert-triage"), new Ops(root))).not.toBe(before)
})

test("the gate and the job see the recipe, the mode and one run id, in a run and in a test", async () => {
  await gated({ lines: ["ok"], code: 0 })
  await recipes.run(root, "alert-triage")
  await recipes.run(root, "alert-triage", { test: true })
  const ids = new Set<string>()
  for (const mode of ["run", "test"]) {
    const gate = seenEnv("gate", mode)
    const job = seenEnv("job", mode)
    for (const env of [gate, job]) {
      expect(env.WHEELHOUSE_ROOT).toBe(root)
      expect(env.WHEELHOUSE_UNATTENDED).toBe("1")
      expect(env.WHEELHOUSE_RECIPE).toBe("alert-triage")
      expect(env.WHEELHOUSE_RECIPE_MODE).toBe(mode)
      expect(String(env.WHEELHOUSE_RECIPE_RUN_ID)).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{8}$/)
    }
    // one id per run, shared by its gate and its job
    expect(job.WHEELHOUSE_RECIPE_RUN_ID).toBe(gate.WHEELHOUSE_RECIPE_RUN_ID)
    ids.add(String(job.WHEELHOUSE_RECIPE_RUN_ID))
  }
  expect(ids.size).toBe(2)
  expect(recipes.newRunId()).not.toBe(recipes.newRunId())
})

test("model: passed to opencode and claude when set, never an empty --model", async () => {
  const rec = await make()
  recipes.writeFrontMatter(rec, "command", "")
  const as = (harness: string, model?: string) => {
    recipes.writeFrontMatter(rec, "harness", harness)
    if (model !== undefined) recipes.writeFrontMatter(rec, "model", model)
    const fresh = records.find(root, "alert-triage")
    delete fresh.meta.command
    if (model === undefined) delete fresh.meta.model
    return recipes.runArgv(fresh, "PROMPT")
  }
  expect(as("codex", "example")).toEqual([
    "codex",
    "exec",
    "--sandbox",
    "workspace-write",
    "--model",
    "example",
    "--",
    "PROMPT",
  ])
  expect(as("opencode")).toEqual(["opencode", "run", "PROMPT"])
  expect(as("claude")).toEqual(["claude", "-p", "PROMPT"])
  expect(as("opencode", "anthropic/claude-sonnet-5-5")).toEqual([
    "opencode",
    "run",
    "--model",
    "anthropic/claude-sonnet-5-5",
    "PROMPT",
  ])
  expect(as("claude", "claude-sonnet-5-5")).toEqual([
    "claude",
    "-p",
    "PROMPT",
    "--model",
    "claude-sonnet-5-5",
  ])
})

test("harness: opencode when neither harness nor command is set; command when only a command is", async () => {
  const rec = await make()
  const fresh = () => records.find(root, "alert-triage")
  const bare = fresh()
  delete bare.meta.harness
  delete bare.meta.command
  expect(recipes.harnessOf(bare)).toBe("opencode")
  expect(recipes.runArgv(bare, "PROMPT")).toEqual(["opencode", "run", "PROMPT"])
  const commandOnly = fresh()
  delete commandOnly.meta.harness
  expect(recipes.harnessOf(commandOnly)).toBe("command")
  expect(recipes.harnessOf(rec)).toBe("command")
})

test("run log: lines appended and parsed, one line each, tags checked, filters by words and days", async () => {
  const rec = await make()
  const now = new Date("2026-12-14T06:01:00Z")
  recipes.appendRun(rec, {
    tag: "noise",
    key: "60% of shared chat turns failed · staging",
    summary: "resolved by itself\nin 40 min",
    link: "https://example.com/r/1",
    now,
  })
  recipes.appendRun(rec, { tag: "real", key: "1 session startups failed", summary: "warm pool empty", now })
  expect(() => recipes.appendRun(rec, { tag: "maybe", summary: "x" })).toThrow("--tag takes one of")
  expect(() => recipes.appendRun(rec, { tag: "ok", summary: "x", link: "not a url" })).toThrow("--link")
  const text = readFileSync(recipes.runsFile(rec), "utf-8")
  expect(text).toStartWith("# Runs: Triage overnight alerts")
  expect(text).toContain(
    "- 2026-12-14 06:01 · noise · 60% of shared chat turns failed - staging · resolved by itself in 40 min · https://example.com/r/1\n",
  )
  const lines = recipes.readRuns(rec)
  expect(lines.map((l) => l.tag)).toEqual(["noise", "real"])
  expect(lines[0]?.link).toBe("https://example.com/r/1")
  // numbers do not matter when searching: "75% of shared chat turns" is the same alert
  expect(recipes.filterRuns(lines, { grep: "75% of shared chat turns" })).toHaveLength(1)
  expect(recipes.filterRuns(lines, { days: 7, now: new Date("2026-12-30T00:00:00Z") })).toHaveLength(0)
})

test("context: the recipe in one line, how often an alert came up, and the latest runs", async () => {
  const rec = await make()
  const now = new Date("2026-12-14T08:00:00Z")
  for (const day of ["08", "10", "13"])
    recipes.appendRun(rec, {
      tag: "noise",
      key: "1 session startups failed",
      summary: "self-resolved",
      now: new Date(`2026-12-${day}T07:00:00Z`),
    })
  const text = recipes.context(rec, { grep: "3 session startups failed", now })
  expect(text).toContain("Recipe Triage overnight alerts (alert-triage): What is new since the last run")
  expect(text).toContain('"3 session startups failed" in the last 30 days: 3 (3 noise); last 7 days: 3')
  expect(text).toContain("Latest runs (newest last):")
  expect(recipes.context(rec, { grep: "giraffe 5xx", now })).toContain("not seen in the last 30 days")
})

test("a run that logs nothing gets the runner's line; one that logged keeps its own", async () => {
  await make({ command: "echo two new alerts" })
  await recipes.run(root, "alert-triage")
  const rec = records.find(root, "alert-triage")
  expect(recipes.readRuns(rec).map((l) => [l.tag, l.summary])).toEqual([["ok", "two new alerts"]])
  recipes.writeFrontMatter(
    rec,
    "command",
    `bun ${JSON.stringify(join(import.meta.dir, "..", "src", "cli.ts"))} recipe log alert-triage --tag real --key giraffe "5xx up"; echo done`,
  )
  await recipes.run(root, "alert-triage", { force: true })
  expect(recipes.readRuns(records.find(root, "alert-triage")).map((l) => l.tag)).toEqual(["ok", "real"])
  await recipes.run(root, "alert-triage", { test: true, force: true })
  expect(recipes.readRuns(records.find(root, "alert-triage"))).toHaveLength(2)
})
