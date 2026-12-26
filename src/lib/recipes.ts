// The recipe runner: a recipe is a record kind (records.ts), and this is what makes it run.
//
//   schedule    daily HH:MM · weekdays HH:MM · every 30m|2h · manual (never due)
//   due         once a day (the gates say), inside a window when `if_missed: skip`, never twice by lock
//   run         one headless harness turn (opencode / claude / codex) or a shell command, unattended, with a timeout;
//               the run sees the recipe's state.yaml (what previous runs found) and writes a session
//   state.yaml  the memory: the runner owns last_run / runs / last_exit, the run owns last_summary / seen
//               (capped); a run that leaves it unparsable counts as failed
//   test        a run that changes nothing (state kept, session marked test), recording the fingerprint;
//               a scheduled run refuses a recipe whose fingerprint changed since its last test
//   gate        an optional shell line run first: exit 0 runs (its stdout joins the prompt), 3 skips quietly
//               (the recipe stays due; the reason is kept in .cache/recipes/<slug>/last-skip.json), else fails
//   env         WHEELHOUSE_ROOT, WHEELHOUSE_UNATTENDED=1, WHEELHOUSE_RECIPE, WHEELHOUSE_RECIPE_MODE (run | test)
//               and WHEELHOUSE_RECIPE_RUN_ID, for the gate and the run alike
//
// A failed run files a signal (`wh signal emit`), so a sick recipe shows up in triage.

import { randomBytes } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import * as paths from "./paths.ts"
import * as records from "./records.ts"
import { section } from "./manual.ts"
import * as signals from "./signals.ts"
import { autosave, withLock } from "./sharing.ts"
import { runCommand } from "./skills.ts"
import { tryOps } from "./config.ts"
import type { Ops } from "./config.ts"
import { setFrontMatterKey, stringify } from "./yaml.ts"
import type { YamlMap } from "./yaml.ts"

export class RecipeError extends Error {
  override name = "RecipeError"
}

export const DEFAULT_MAX_MINUTES = 30
/** A `if_missed: skip` recipe fires this long after its minute; later the same day, it stays quiet. */
export const MISS_WINDOW_MINUTES = 60
/** The most `seen` keys a state file keeps. */
export const SEEN_CAP = 100
/** A gate is killed past this. */
export const GATE_TIMEOUT_MS = 60_000
/** Exit code of a gate that says "not now": the run is skipped, not failed, and the recipe stays due. */
export const GATE_SKIP = 3
/** The most of a gate's stdout the prompt is given. */
export const GATE_OUTPUT_CAP = 4000

export interface Schedule {
  kind: "manual" | "daily" | "weekdays" | "interval"
  /** "HH:MM", for daily and weekdays. */
  at?: string
  /** For interval. */
  minutes?: number
}

/** `weekdays 09:00`-style schedule text; `manual` and anything unparsable never fire. */
export function parseSchedule(text: unknown): Schedule {
  const s = String(text ?? "manual")
    .trim()
    .toLowerCase()
  const daily = /^(?:daily|weekdays)\s+(\d{1,2}):(\d{2})$/.exec(s)
  if (daily)
    return {
      kind: s.startsWith("weekdays") ? "weekdays" : "daily",
      at: `${(daily[1] ?? "").padStart(2, "0")}:${daily[2] ?? "00"}`,
    }
  const every = /^every\s+(\d{1,3})\s*([mh])$/.exec(s)
  if (every) return { kind: "interval", minutes: Number(every[1]) * (every[2] === "h" ? 60 : 1) }
  return { kind: "manual" }
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

/** The schedule that applies on this machine: the record's own, overridden by `recipes.<slug>.schedule` in
 * config (the local file, usually) — the same job at a different time on a laptop and a server. */
export function scheduleOf(cfg: Ops | null, rec: records.Rec): Schedule {
  const override = cfg?.get(`recipes.${rec.slug}.schedule`)
  return override === undefined ? parseSchedule(rec.meta.schedule) : parseSchedule(override)
}

/** Whether the recipe may fire here: `recipes.<slug>.enabled: false` in config pauses it on this machine
 * without touching the shared record; the record's own `status: paused` pauses it everywhere. */
export function enabledOf(cfg: Ops | null, rec: records.Rec): boolean {
  if (rec.status !== "open") return false
  const v = cfg?.get(`recipes.${rec.slug}.enabled`)
  return v === undefined || (v !== false && String(v) !== "false")
}

/** Whether the recipe is due at `now`, given its last run. Nothing is due twice a day or out of window. */
export function isDue(rec: records.Rec, now: Date, cfg: Ops | null = null): boolean {
  if (rec.status !== "open" || rec.kind !== "recipe" || !enabledOf(cfg, rec)) return false
  const schedule = scheduleOf(cfg, rec)
  if (schedule.kind === "manual") return false
  const state = readState(rec)
  const last = state.last_run ? Date.parse(String(state.last_run)) : 0
  const nowMin = now.getHours() * 60 + now.getMinutes()
  if (schedule.kind === "interval") {
    if (!Number.isFinite(last)) return true
    return now.getTime() - last >= (schedule.minutes ?? 0) * 60_000
  }
  // once a day
  if (Number.isFinite(last) && sameDay(last, now.getTime())) return false
  const at = minutes(schedule.at ?? "00:00")
  if (nowMin < at) return false
  if (schedule.kind === "weekdays" && (now.getDay() === 0 || now.getDay() === 6)) return false
  // A missed fire: `run` catches up any time that day (a human chose to be forgiving); `skip` (the default)
  // keeps quiet outside the hour after its minute.
  if (String(rec.meta.if_missed) === "run") return true
  return nowMin < at + MISS_WINDOW_MINUTES
}

/** A day-wise comparison that ignores time zones' midnight edge cases. */
function sameDay(a: number, b: number): boolean {
  const da = new Date(a)
  const db = new Date(b)
  return (
    da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate()
  )
}

export interface RecipeState {
  last_run?: string
  last_summary?: string
  seen?: string[]
  runs?: number
  last_exit?: number
}

export function stateFile(rec: records.Rec): string {
  return join(rec.dir, "state.yaml")
}

/** The recipe's memory, or `{}` when it has none yet. An unparsable file reads as none; health says so. */
export function readState(rec: records.Rec): RecipeState {
  const raw = readStateRaw(rec)
  if (!raw) return {}
  const seen = Array.isArray(raw.seen) ? raw.seen.map(String).filter(Boolean) : []
  return {
    last_run: String(raw.last_run ?? "") || undefined,
    last_summary: String(raw.last_summary ?? "") || undefined,
    seen,
    runs: Number(raw.runs) || 0,
    last_exit: Number(raw.last_exit) || 0,
  }
}

/** Every recipe record, oldest first. */
export function all(root: string): records.Rec[] {
  return records.allRecords(root).filter((r) => r.kind === "recipe")
}

export function find(root: string, slug: string): records.Rec {
  const r = all(root).find((x) => x.slug === slug)
  if (!r) throw new RecipeError(`no recipe ${slug} (wh recipe list? the kind is records/recipes/)`)
  return r
}

// ---- the run log -------------------------------------------------------------------------------------------
//
// runs.md, beside recipe.md: one line per run (or per finding, for a recipe that fires on events), newest last,
//   - 2026-12-14 06:01 · noise · 60% of shared chat turns failed · staging only, resolved in 40 min · <link>
// written by `wh recipe log` (the run) or by the runner when the run wrote none. `wh recipe runs` and
// `wh recipe context` read it: the memory a run checks first ("has this fired before, and what was it?").

export const RUN_TAGS = ["ok", "nothing", "noise", "known", "real", "failed"] as const
export type RunTag = (typeof RUN_TAGS)[number]
const KEY_CAP = 140
const SUMMARY_CAP = 300

export interface RunLine {
  /** `YYYY-MM-DD HH:MM`, UTC. */
  at: string
  tag: RunTag
  key: string
  summary: string
  link: string | null
}

export const runsFile = (rec: records.Rec) => join(rec.dir, "runs.md")

const oneLine = (text: string, cap: number) =>
  text.replaceAll(/\s+/g, " ").replaceAll(" · ", " - ").trim().slice(0, cap)

const LINE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · ([a-z]+) · (.*?) · (.*?)(?: · (https?:\/\/\S+))?$/

export function parseRuns(text: string): RunLine[] {
  const out: RunLine[] = []
  for (const line of text.replaceAll("\r\n", "\n").split("\n")) {
    const m = LINE.exec(line.trim())
    if (!m || !RUN_TAGS.includes(m[2] as RunTag)) continue
    out.push({
      at: m[1] as string,
      tag: m[2] as RunTag,
      key: m[3] as string,
      summary: m[4] as string,
      link: m[5] ?? null,
    })
  }
  return out
}

export function readRuns(rec: records.Rec): RunLine[] {
  return existsSync(runsFile(rec)) ? parseRuns(readFileSync(runsFile(rec), "utf-8")) : []
}

/** Add one line to the run log (and the file's header, the first time). Returns the line as written. */
export function appendRun(
  rec: records.Rec,
  entry: { tag: string; key?: string; summary: string; link?: string | null; now?: Date },
): RunLine {
  if (!RUN_TAGS.includes(entry.tag as RunTag))
    throw new RecipeError(`--tag takes one of: ${RUN_TAGS.join(", ")} (not ${entry.tag})`)
  const link = entry.link?.trim() || null
  if (link && !/^https?:\/\/\S+$/.test(link)) throw new RecipeError("--link takes one http(s) URL")
  const summary = oneLine(entry.summary, SUMMARY_CAP)
  if (!summary) throw new RecipeError("a run log line needs a summary")
  const line: RunLine = {
    at: (entry.now ?? new Date()).toISOString().slice(0, 16).replace("T", " "),
    tag: entry.tag as RunTag,
    key: oneLine(entry.key || "run", KEY_CAP) || "run",
    summary,
    link,
  }
  const file = runsFile(rec)
  const head = existsSync(file)
    ? ""
    : `# Runs: ${rec.title}\n\nOne line per run (or per alert), newest last: when (UTC) · ${RUN_TAGS.join(" | ")} · what it was about · what it found. Written with \`wh recipe log\`; read with \`wh recipe runs\`.\n\n`
  appendFileSync(
    file,
    `${head}- ${line.at} · ${line.tag} · ${line.key} · ${line.summary}${link ? ` · ${link}` : ""}\n`,
  )
  return line
}

/** Lines since `days` ago (all when not given), whose key or summary contains `grep` (case-insensitive). */
export function filterRuns(
  lines: RunLine[],
  opts: { grep?: string; days?: number; now?: Date } = {},
): RunLine[] {
  const since = opts.days ? (opts.now ?? new Date()).getTime() - opts.days * 86_400_000 : 0
  const needle = opts.grep?.toLowerCase().replaceAll(/\d+(?:\.\d+)?/g, "#")
  return lines.filter((l) => {
    if (since && Date.parse(`${l.at.replace(" ", "T")}:00Z`) < since) return false
    if (!needle) return true
    const hay = `${l.key} ${l.summary}`.toLowerCase().replaceAll(/\d+(?:\.\d+)?/g, "#")
    return hay.includes(needle)
  })
}

const counts = (lines: RunLine[]) =>
  RUN_TAGS.map((t) => [t, lines.filter((l) => l.tag === t).length] as const)
    .filter(([, n]) => n)
    .map(([t, n]) => `${n} ${t}`)
    .join(", ")

/** What a run should know before it starts: the recipe in one line, how often `grep` came up, the latest runs. */
export function context(rec: records.Rec, opts: { grep?: string; limit?: number; now?: Date } = {}): string {
  const now = opts.now ?? new Date()
  const body = existsSync(rec.main) ? readFileSync(rec.main, "utf-8") : ""
  const what = (section(body, "What it does") || String(rec.meta.summary ?? "")).split("\n")[0]?.trim() ?? ""
  const lines = readRuns(rec)
  const month = filterRuns(lines, { days: 30, now })
  const out = [
    `Recipe ${rec.title} (${rec.slug})${what ? `: ${what}` : ""}`,
    lines.length
      ? `Runs: ${lines.length} logged; last 30 days: ${month.length}${month.length ? ` (${counts(month)})` : ""}.`
      : "No runs logged yet.",
  ]
  if (opts.grep) {
    const hit = filterRuns(lines, { grep: opts.grep, days: 30, now })
    const week = filterRuns(hit, { days: 7, now })
    out.push(
      hit.length
        ? `"${opts.grep}" in the last 30 days: ${hit.length} (${counts(hit)}); last 7 days: ${week.length}. Matching runs:`
        : `"${opts.grep}": not seen in the last 30 days.`,
      ...hit.slice(-(opts.limit ?? 10)).map(format),
    )
  }
  const recent = lines.slice(-(opts.limit ?? 10))
  if (recent.length) out.push("Latest runs (newest last):", ...recent.map(format))
  return out.join("\n")
}

export const format = (l: RunLine) =>
  `  - ${l.at} · ${l.tag} · ${l.key} · ${l.summary}${l.link ? ` · ${l.link}` : ""}`

export type RunMode = "run" | "test"

/** A unique id for one run: its start time and some random hex. */
export function newRunId(now: Date = new Date()): string {
  return `${now
    .toISOString()
    .replaceAll(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")}-${randomBytes(4).toString("hex")}`
}

/** What a gate and a run see besides the user's environment: unattended, and which recipe, mode and run. */
export function runEnv(root: string, rec: records.Rec, mode: RunMode, runId: string): Record<string, string> {
  return {
    WHEELHOUSE_ROOT: root,
    WHEELHOUSE_UNATTENDED: "1",
    WHEELHOUSE_RECIPE: rec.slug,
    WHEELHOUSE_RECIPE_MODE: mode,
    WHEELHOUSE_RECIPE_RUN_ID: runId,
  }
}

export interface RunResult {
  ok: boolean
  summary: string
  exit: number
  session: string
  /** The gate said not now (exit 3): nothing ran, nothing was written but the skip's reason. */
  skipped?: boolean
}

/**
 * One run of the recipe: its gate when it has one, then a headless harness turn (or its `command:`) with the
 * prompt, the state and the gate's findings; then a session file, the state's mechanical fields, and an autosave.
 * `test` changes nothing the next run would see, and pins the fingerprint once the gate let it through. `force`
 * skips the fingerprint check and the gate. Returns what the run said (its last line, for `wh recipe run`).
 */
export async function run(
  root: string,
  slug: string,
  opts: { test?: boolean; now?: Date; force?: boolean; timeoutMs?: number } = {},
): Promise<RunResult> {
  const rec = find(root, slug)
  const cfg = tryOps(root)
  const now = opts.now ?? new Date()
  const test = opts.test === true
  if (!test && !opts.force) checkFingerprint(root, rec, cfg)
  const state = readState(rec)
  const logged = readRuns(rec).length
  const env = runEnv(root, rec, test ? "test" : "run", newRunId(now))
  const gate = gateOf(rec)
  const maxMinutes = Number(rec.meta.max_minutes) || DEFAULT_MAX_MINUTES
  const out = await withLock(
    join(paths.cacheDir(root), `recipe-${slug}.lock`),
    async (): Promise<{ exit: number; out: string } | { skip: string }> => {
      let fromGate = ""
      if (gate && !opts.force) {
        const g = await runGate(root, gate, env)
        if (g.exit === GATE_SKIP) return { skip: g.reason }
        if (g.exit !== 0) return { exit: g.exit, out: g.text }
        fromGate = g.stdout
      }
      if (test) writeFingerprint(root, rec, cfg)
      return spawnRun(
        root,
        rec,
        buildPrompt(rec, state, fromGate),
        (opts.timeoutMs ?? maxMinutes * 60_000) + 30_000,
        env,
      )
    },
  )
  if ("skip" in out) {
    writeSkip(root, slug, { at: now.toISOString(), reason: out.skip })
    return { ok: true, skipped: true, summary: out.skip, exit: GATE_SKIP, session: "" }
  }
  const summary = summarize(out)
  const session = writeSession(rec, now, test, summary, out.exit)
  if (!test && readRuns(rec).length === logged)
    try {
      appendRun(rec, { tag: out.exit === 0 ? "ok" : "failed", summary, now })
    } catch {
      // the session file has the summary anyway
    }
  if (!test) {
    const next = applyRun(state, rec, now, summary, out.exit)
    writeState(rec, next)
  }
  try {
    await autosave(root)
  } catch {
    // the next session's autosave commits the run; the run itself already happened
  }
  if (out.exit !== 0)
    signals.emitQuiet(root, {
      source: "probe",
      category: "failure",
      target: `script:recipe ${slug}`,
      basis: "counted-event",
      evidence: `recipe ${slug} exited ${out.exit}${out.out ? `: ${out.out.slice(0, 160)}` : ""}`,
      detail: `recipe ${slug} exit ${out.exit}`,
    })
  return { ok: out.exit === 0, summary, exit: out.exit, session }
}

/** The recipe's `gate:` shell line, or "" when it has none. */
export function gateOf(rec: records.Rec): string {
  const g = rec.meta.gate
  return g === undefined || g === null ? "" : String(g).trim()
}

/**
 * Run a gate from the ops repo root with the run's environment. `reason` (a skip's) is its first output line;
 * `text` (a failure's) ends with a line naming the exit, which becomes the failed run's summary.
 */
async function runGate(
  root: string,
  gate: string,
  env: Record<string, string>,
): Promise<{ exit: number; stdout: string; reason: string; text: string }> {
  const r = await runCommand(gate, root, GATE_TIMEOUT_MS, { env, group: true }).catch((error: unknown) => ({
    code: 127,
    out: "",
    err: `could not start: ${(error as Error).message}`,
    timedOut: false,
  }))
  const exit = r.timedOut ? 124 : r.code
  const said = `${r.out}\n${r.err}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const first = said[0] ?? ""
  const why = r.timedOut ? `timed out after ${GATE_TIMEOUT_MS / 1000} s` : `exited ${exit}`
  return {
    exit,
    stdout: r.out.trim().slice(0, GATE_OUTPUT_CAP),
    reason: (first || "the gate said not now").slice(0, 400),
    text: [...said.slice(0, 40), `gate ${why}${first ? `: ${first}` : ""}`].join("\n").slice(-4000),
  }
}

export interface Skip {
  at: string
  reason: string
}

const skipFile = (root: string, slug: string) => join(paths.cacheDir(root), "recipes", slug, "last-skip.json")

/** The last time the gate skipped this recipe on this machine, or null. */
export function readSkip(root: string, slug: string): Skip | null {
  try {
    const s = JSON.parse(readFileSync(skipFile(root, slug), "utf-8"))
    return s && typeof s.at === "string" ? { at: s.at, reason: String(s.reason ?? "") } : null
  } catch {
    return null
  }
}

function writeSkip(root: string, slug: string, skip: Skip) {
  try {
    mkdirSync(dirname(skipFile(root, slug)), { recursive: true })
    writeFileSync(skipFile(root, slug), `${JSON.stringify(skip)}\n`)
  } catch {
    // health just does not show it
  }
}

/** The prompt a run is told: the recipe's Prompt section, its state, and what to do with both. */
export function buildPrompt(rec: records.Rec, state: RecipeState, fromGate = ""): string {
  const body = existsSync(rec.main) ? readFileSync(rec.main, "utf-8") : ""
  const prompt = section(body, "Prompt") || "Do the work this recipe describes."
  const seen = (state.seen ?? []).slice(0, 20)
  const gate = fromGate.trim().slice(0, GATE_OUTPUT_CAP)
  return [
    `You are running the recipe "${rec.title}" unattended. Nobody will confirm anything: a guard rail that would ask is refused instead.`,
    prompt,
    state.last_run
      ? `The last run was ${String(state.last_run)} and found: ${String(state.last_summary ?? "(no summary)")}`
      : "This is the first run.",
    seen.length ? `Already seen (do not report again unless it changed): ${seen.join(", ")}` : "",
    recentRuns(rec),
    gate ? `## From the gate\n\nWhat the recipe's gate found before this run:\n\n${gate}` : "",
    `When done: in state.yaml set last_summary to one line of what is new, and add anything you reported to seen (keep it under ${SEEN_CAP} keys). Nothing else in state.yaml: last_run, runs and last_exit are the runner's.`,
    `Then stop: the runner writes the session file.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The run log's latest lines for the prompt, and how to add one per finding. */
function recentRuns(rec: records.Rec): string {
  const recent = readRuns(rec).slice(-10)
  return [
    recent.length
      ? `Latest runs (newest last; \`wh recipe runs ${rec.slug} --grep <words>\` searches them all):\n${recent.map(format).join("\n")}`
      : "",
    `For each thing you checked, you may log a line: \`wh recipe log ${rec.slug} --tag <${RUN_TAGS.join("|")}> --key "<what it was about>" "<what you found>"\`. Without one, the runner logs your summary.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** One unattended harness turn. `harness: command` runs the recipe's own shell line with the prompt on stdin. */
async function spawnRun(
  root: string,
  rec: records.Rec,
  prompt: string,
  timeoutMs: number,
  runEnvironment: Record<string, string>,
): Promise<{ exit: number; out: string }> {
  const harness = harnessOf(rec)
  // A test run publishes nothing: its tools read WHEELHOUSE_RECIPE_MODE=test and only record what they would send.
  const env = { ...process.env, ...runEnvironment }
  const argv = runArgv(rec, prompt)
  if (harness === "command" && !rec.meta.command)
    throw new RecipeError(`recipe ${rec.slug} has neither a harness nor a command`)
  try {
    const proc = Bun.spawn(argv, {
      cwd: root,
      env,
      stdin: harness === "command" ? "pipe" : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    if (harness === "command" && proc.stdin) {
      proc.stdin.write(prompt)
      proc.stdin.end()
    }
    const timer = setTimeout(() => proc.kill(), timeoutMs)
    const [out, err, exit] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    clearTimeout(timer)
    // codex exec puts its progress log on stderr and the final answer on stdout.
    const output = argv[0] === "codex" && exit === 0 ? out : `${out}${err}`
    return { exit: exit === null ? 124 : exit, out: output.trim().slice(0, 4000) }
  } catch (error) {
    return { exit: 127, out: `could not start: ${(error as Error).message}` }
  }
}

/** The harness a run uses: `harness:` when set, else `command` for a recipe with a `command:` line, else opencode
 * (what `wh recipe new` documents; before 0.9 a recipe with neither failed to start). */
export function harnessOf(rec: records.Rec): string {
  const set =
    rec.meta.harness === undefined || rec.meta.harness === null ? "" : String(rec.meta.harness).trim()
  return set || (rec.meta.command ? "command" : "opencode")
}

/** How a run starts: its `command:` through `sh -c`, or a headless harness turn, with `--model` when `model:` is
 * set (never an empty one). */
export function runArgv(rec: records.Rec, prompt: string): string[] {
  const harness = harnessOf(rec)
  if (harness === "command" || rec.meta.command) return ["sh", "-c", String(rec.meta.command ?? "true")]
  const model = rec.meta.model === undefined || rec.meta.model === null ? "" : String(rec.meta.model).trim()
  const withModel = model ? ["--model", model] : []
  if (harness === "codex")
    return ["codex", "exec", "--sandbox", "workspace-write", ...withModel, "--", prompt]
  return harness === "claude"
    ? ["claude", "-p", prompt, ...withModel]
    : ["opencode", "run", ...withModel, prompt]
}

/** The run's summary: its last non-empty line, which the prompt asked to be the one-line what-is-new. */
function summarize(out: { exit: number; out: string }): string {
  const lines = out.out.split("\n").map((l) => l.trim())
  const text = lines.toReversed().find((l) => l && !l.startsWith("("))
  return (text ?? (out.exit === 0 ? "ran" : `exited ${out.exit}`)).slice(0, 400)
}

function writeSession(rec: records.Rec, now: Date, test: boolean, summary: string, exit: number) {
  const nn = String(records.nextSessionNumber(rec)).padStart(2, "0")
  const name = `${nn}-run-${now.toISOString().slice(0, 10)}${test ? "-test" : ""}.md`
  const file = join(rec.dir, "sessions", name)
  mkdirSync(join(rec.dir, "sessions"), { recursive: true })
  const meta: YamlMap = {
    session: Number(nn),
    angle: test ? "test run" : "run",
    date: now.toISOString().slice(0, 10),
    author: "recipe",
    ...(test ? { test: true } : {}),
    ...(exit !== 0 ? { exit } : {}),
  }
  writeFileSync(
    file,
    `---\n${stringify(meta)}---\n\n# Session ${nn}: ${test ? "test run" : "run"}\n\n## What changed\n\n${summary}\n\n## Hand-off\n\nNext: ${summary}\n\nOnly on this machine: none\n`,
  )
  return file
}

/** The state after a run: the runner's fields updated, the run's summary and seen kept (capped). */
function applyRun(
  state: RecipeState,
  rec: records.Rec,
  now: Date,
  summary: string,
  exit: number,
): RecipeState {
  const after = readStateAfterRun(rec, state)
  return {
    ...after,
    last_run: now.toISOString(),
    last_summary: summary,
    runs: (Number(state.runs) || 0) + 1,
    last_exit: exit,
  }
}

/** What the run left in state.yaml (its summary and seen), falling back to what was there before. */
function readStateAfterRun(rec: records.Rec, before: RecipeState): RecipeState {
  const raw = readStateRaw(rec)
  if (!raw) return { last_summary: before.last_summary, seen: before.seen }
  const seen = Array.isArray(raw.seen) ? raw.seen.map(String).filter(Boolean).slice(0, SEEN_CAP) : before.seen
  const summary = String(raw.last_summary ?? before.last_summary ?? "")
  return { last_summary: summary, seen }
}

/** The raw file as a map, or null when it does not parse (a failed run leaves it for health to report). */
function readStateRaw(rec: records.Rec): YamlMap | null {
  const f = stateFile(rec)
  if (!existsSync(f)) return {}
  try {
    return Bun.YAML.parse(readFileSync(f, "utf-8")) as YamlMap
  } catch {
    return null
  }
}

export function writeState(rec: records.Rec, state: RecipeState) {
  writeFileSync(
    stateFile(rec),
    `${stringify({
      last_run: state.last_run ?? "",
      runs: state.runs ?? 0,
      last_exit: state.last_exit ?? 0,
      last_summary: state.last_summary ?? "",
      seen: state.seen ?? [],
    })}`,
  )
}

/** One run of every due recipe (the timer's whole job): tested recipes only, once, in order. An untested or
 * re-edited recipe is skipped here — a person runs or tests it by hand. */
export async function runDue(
  root: string,
  now = new Date(),
): Promise<{ slug: string; ok: boolean; summary: string; skipped?: boolean }[]> {
  const out: { slug: string; ok: boolean; summary: string; skipped?: boolean }[] = []
  const cfg = tryOps(root)
  const allowed = new Set(scheduledOk(root, cfg).map((x) => x.slug))
  for (const rec of all(root)) {
    if (!allowed.has(rec.slug) || !isDue(rec, now, cfg)) continue
    const r = await run(root, rec.slug, { now }).catch((error: unknown): RunResult => ({
      ok: false,
      summary: (error as Error).message,
      exit: 1,
      session: "",
    }))
    out.push({ slug: rec.slug, ok: r.ok, summary: r.summary, ...(r.skipped ? { skipped: true } : {}) })
  }
  return out
}

// ---- tested fingerprints -------------------------------------------------------------------------------------

/** What a test pins: the recipe text, the kernel, and how it runs. Any change re-requests a test. The
 * fingerprint's own keys are stripped first, or it would hash itself. */
export function fingerprint(root: string, rec: records.Rec, cfg: Ops | null): string {
  const text = existsSync(rec.main) ? readFileSync(rec.main, "utf-8") : ""
  const clean = text
    .split("\n")
    .filter((l) => !/^(fingerprint|tested):/.test(l))
    .join("\n")
  const input = JSON.stringify([
    clean,
    cfg?.version ?? "",
    String(rec.meta.harness ?? ""),
    String(rec.meta.command ?? ""),
    String(rec.meta.model ?? ""),
  ])
  return Bun.SHA256.hash(input, "hex").slice(0, 16)
}

function checkFingerprint(root: string, rec: records.Rec, cfg: Ops | null) {
  const tested = String(rec.meta.fingerprint ?? "")
  // never tested: allowed when a person runs it by hand; the timer checks separately
  if (!tested) return
  if (tested !== fingerprint(root, rec, cfg))
    throw new RecipeError(
      `recipe ${rec.slug} changed since its last test: run \`wh recipe test ${rec.slug}\` again`,
    )
}

/** `wh recipe test`: run now, change nothing, and pin the recipe's fingerprint. */
export function writeFingerprint(root: string, rec: records.Rec, cfg: Ops | null) {
  writeFrontMatter(rec, "fingerprint", fingerprint(root, rec, cfg))
  writeFrontMatter(rec, "tested", new Date().toISOString().slice(0, 10))
}

/** One front-matter key on a record's main file, kept on disk (autosave commits it). */
export function writeFrontMatter(rec: records.Rec, key: string, value: unknown) {
  if (!existsSync(rec.main)) return
  writeFileSync(rec.main, setFrontMatterKey(readFileSync(rec.main, "utf-8"), key, value))
}

/** The recipes a scheduled run may fire: tested, open, and with a schedule. */
export function scheduledOk(root: string, cfg: Ops | null): { slug: string; why: string }[] {
  return all(root)
    .filter((r) => enabledOf(cfg, r) && scheduleOf(cfg, r).kind !== "manual")
    .filter((r) => {
      if (!String(r.meta.fingerprint ?? "")) return false
      return String(r.meta.fingerprint) === fingerprint(root, r, cfg)
    })
    .map((r) => ({ slug: r.slug, why: String(r.meta.schedule) }))
}

// ---- health --------------------------------------------------------------------------------------------------

export interface RecipeHealth {
  slug: string
  schedule: string
  due: boolean
  lastRun: string
  lastSummary: string
  runs: number
  lastExit: number
  tested: boolean
  stateParses: boolean
  enabled: boolean
  problem: string
  /** The recipe's gate, or "". */
  gate: string
  /** The gate's last skip on this machine, when it is newer than the last run. */
  lastSkip: Skip | null
}

export function health(root: string, cfg: Ops | null, now = new Date()): RecipeHealth[] {
  return all(root)
    .map((rec) => {
      const raw = readStateRaw(rec)
      const state = raw ?? {}
      const schedule = String(cfg?.get(`recipes.${rec.slug}.schedule`) ?? rec.meta.schedule ?? "manual")
      const fp = String(rec.meta.fingerprint ?? "")
      const fpOk = !fp || fp === fingerprint(root, rec, cfg)
      const problem = !enabledOf(cfg, rec)
        ? "disabled here (recipes.<slug>.enabled: false in config)"
        : schedule === "manual"
          ? "not scheduled (manual)"
          : raw === null
            ? "state.yaml does not parse: the last run broke the memory"
            : !fp
              ? "never tested: `wh recipe test` before it may fire"
              : !fpOk
                ? "changed since its last test: retest"
                : ""
      const lastRun = String(state.last_run ?? "")
      const skip = readSkip(root, rec.slug)
      const lastSkip = skip && (!lastRun || Date.parse(skip.at) > Date.parse(lastRun)) ? skip : null
      return {
        slug: rec.slug,
        schedule,
        due: isDue(rec, now, cfg),
        enabled: enabledOf(cfg, rec),
        lastRun,
        lastSummary: String(state.last_summary ?? ""),
        runs: Number(state.runs) || 0,
        lastExit: Number(state.last_exit) || 0,
        tested: Boolean(fp),
        stateParses: raw !== null,
        problem,
        gate: gateOf(rec),
        lastSkip,
      }
    })
    .toSorted((a, b) => a.slug.localeCompare(b.slug))
}

// ---- the timer -----------------------------------------------------------------------------------------------

/** One content-free timer per ops repo: wake `wh recipe due` every 5 minutes. Nothing per recipe, nothing the
 * recipe can make stale; the due check (a few YAML files) costs a fraction of a second. */
export const TIMER_MINUTES = 5

/** The timer's name for this ops repo, stable and namespaced. */
export function timerName(root: string): string {
  return `com.wheelhouse.recipes.${(tryOps(root)?.name ?? paths.root().split(/[\\/]/).pop() ?? "ops")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")}`
}

function timerActive(root: string): boolean {
  const name = timerName(root)
  if (process.platform === "darwin")
    return existsSync(join(homedir(), "Library", "LaunchAgents", `${name}.plist`))
  if (process.platform === "linux") {
    const base = join(homedir(), ".config", "systemd", "user")
    return existsSync(join(base, `${name}.timer`))
  }
  // Windows: schtasks has no cheap file check; `wh recipe health` runs the query
  return false
}

/** Whether anything is scheduled to fire (so the timer matters at all). */
export function timerWanted(root: string, cfg: Ops | null): boolean {
  return scheduledOk(root, cfg).length > 0
}

/** The absolute bun that runs the CLI: launchd and systemd start with no PATH worth the name. */
function bunPath(): string {
  const p = process.execPath
  if (!p || !existsSync(p)) throw new RecipeError("cannot find this Bun's path for the timer; use --print")
  return p
}

/**
 * Install (or, with `--print`, only show) the one timer. From a sandboxed session only the print exists: the
 * commands are for the user's own terminal, once per machine. Returns what to show the user.
 */
/** The start of a line installTimer returns when the timer could not be set up (`wh recipe install` exits 1). */
export const TIMER_FAILED = "the timer is not running:"

export async function installTimer(
  root: string,
  opts: {
    print?: boolean
    /** Tests: where LaunchAgents lives, and what runs launchctl (os.homedir() ignores a changed HOME). */
    home?: string
    run?: (argv: string[]) => Promise<{ ok: boolean; out: string }>
  } = {},
): Promise<string[]> {
  const exec = opts.run ?? shell
  const name = timerName(root)
  const bun = bunPath()
  const out: string[] = []
  const sandboxed = Boolean(process.env.SANDBOX_RUNTIME) || /claude/i.test(process.env.TMPDIR ?? "")
  const doIt = opts.print !== true && !sandboxed
  if (sandboxed && !opts.print)
    out.push("inside a sandbox: printing the setup instead; run it in your own terminal")
  if (process.platform === "darwin") {
    const file = join(opts.home ?? homedir(), "Library", "LaunchAgents", `${name}.plist`)
    const log = join(paths.cacheDir(root), "recipe-timer.log")
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${name}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bun}</string>
    <string>${join(root, "src", "cli.ts")}</string>
    <string>recipe</string>
    <string>due</string>
  </array>
  <key>WorkingDirectory</key><string>${root}</string>
  <key>StartInterval</key><integer>${TIMER_MINUTES * 60}</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`
    if (doIt) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, plist)
      // Unload a previous copy (fails harmlessly when there is none), then load this one: without the load the
      // timer never runs and no recipe ever fires.
      const again = (await exec(["launchctl", "unload", file])).ok
      const load = await exec(["launchctl", "load", "-w", file])
      out.push(
        `wrote ${file}`,
        load.ok
          ? `launchctl: ${again ? "reloaded" : "loaded"}`
          : `${TIMER_FAILED} launchctl load: ${load.out || "no output"}; run: launchctl load -w ${file}`,
      )
    } else {
      out.push(`write this to ${file}:`, plist, `then: launchctl load ${file}`)
    }
  } else if (process.platform === "linux") {
    const base = join(homedir(), ".config", "systemd", "user")
    const service = `[Unit]\nDescription=wheelhouse recipes: ${name}\n\n[Service]\nType=oneshot\nWorkingDirectory=${root}\nExecStart=${bun} ${join(root, "src", "cli.ts")} recipe due\n`
    const timer = `[Unit]\nDescription=wheelhouse recipes: ${name}\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=${TIMER_MINUTES}min\n\n[Install]\nWantedBy=timers.target\n`
    if (doIt) {
      mkdirSync(base, { recursive: true })
      writeFileSync(join(base, `${name}.service`), service)
      writeFileSync(join(base, `${name}.timer`), timer)
      out.push(
        `wrote ${name}.service and ${name}.timer`,
        `systemctl: ${(await shell(["systemctl", "--user", "daemon-reload"])).ok ? "reloaded" : "reload yourself"}`,
      )
      const enable = await shell(["systemctl", "--user", "enable", "--now", `${name}.timer`])
      out.push(
        enable.ok
          ? `enabled ${name}.timer`
          : `${TIMER_FAILED} systemctl enable: ${enable.out || "no output"}; run: systemctl --user enable --now ${name}.timer`,
      )
    } else {
      out.push(
        `write ${join(base, `${name}.service`)}:`,
        service,
        `write ${join(base, `${name}.timer`)}:`,
        timer,
        `then: systemctl --user daemon-reload && systemctl --user enable --now ${name}.timer`,
      )
    }
  } else if (process.platform === "win32") {
    const task = `schtasks /Create /F /TN "${name}" /SC MINUTE /MO ${TIMER_MINUTES} /TR "\\"${bun}\\" \\"${join(root, "src", "cli.ts")}\\" recipe due"`
    if (doIt) {
      const r = await shell(task.split(" "))
      out.push(r.ok ? `created the scheduled task ${name}` : `${TIMER_FAILED} schtasks: ${r.out}`)
    } else {
      out.push(`run in PowerShell (once): ${task}`)
    }
  } else {
    out.push(
      `no timer for this platform; run this every ${TIMER_MINUTES} minutes by what you have:`,
      `${bun} ${join(root, "src", "cli.ts")} recipe due`,
    )
  }
  return out
}

async function shell(argv: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" })
    const out = await new Response(p.stdout).text()
    const err = await new Response(p.stderr).text()
    return { ok: (await p.exited) === 0, out: `${out}${err}`.trim().slice(0, 200) }
  } catch {
    return { ok: false, out: "" }
  }
}

/** Whether the timer is installed (macOS and Linux by its file; Windows asks schtasks). */
export async function timerInstalled(root: string): Promise<boolean> {
  if (process.platform === "win32") {
    const r = await shell(["schtasks", "/Query", "/TN", timerName(root)])
    return r.ok
  }
  return timerActive(root)
}

// ---- enabling, locally ---------------------------------------------------------------------------------------

/**
 * `recipes.<slug>.enabled` in config.local.yaml, by line surgery: the file is small but hand-edited, and a
 * YAML round-trip would eat its comments. Creates the `recipes:` and `<slug>:` blocks when missing. Returns
 * the file written.
 */
export function setEnabled(root: string, slug: string, enabled: boolean): string {
  const file = join(root, "config.local.yaml")
  const on = String(enabled)
  const save = () => writeFileSync(file, `${lines.join("\n").replace(/\n*$/, "\n")}`)
  const lines = existsSync(file) ? readFileSync(file, "utf-8").split("\n") : []
  // The recipes: block, if there is one: its lines are indented under it.
  const rStart = lines.findIndex((l) => /^recipes:\s*$/.test(l))
  if (rStart === -1) {
    lines.push("recipes:", `  ${slug}:`, `    enabled: ${on}`)
    save()
    return file
  }
  let rEnd = lines.length
  for (let i = rStart + 1; i < lines.length; i++) {
    const l = lines[i] ?? ""
    if (l && !/^\s/.test(l)) {
      rEnd = i
      break
    }
  }
  const rel = sStartOf(lines, rStart, rEnd, slug)
  if (rel === -1) {
    lines.splice(rStart + 1, 0, `  ${slug}:`, `    enabled: ${on}`)
    save()
    return file
  }
  const at = rStart + 1 + rel
  let sEnd = rEnd
  for (let i = at + 1; i < rEnd; i++) {
    const l = lines[i] ?? ""
    if (l && !/^ {4}/.test(l)) {
      sEnd = i
      break
    }
  }
  for (let i = at + 1; i < sEnd; i++)
    if (/^ {4}enabled:/.test(lines[i] ?? "")) {
      lines[i] = `    enabled: ${on}`
      save()
      return file
    }
  lines.splice(at + 1, 0, `    enabled: ${on}`)
  save()
  return file
}

function sStartOf(lines: string[], from: number, to: number, slug: string): number {
  for (let i = from + 1; i < to; i++)
    if (new RegExp(`^  ${slug}:\\s*$`).test(lines[i] ?? "")) return i - from - 1
  return -1
}

// ---- the built-in recipes ------------------------------------------------------------------------------------

/** Recipes the kernel ships as templates: `wh recipe new <slug> --from <name>`. Never enabled until tested. */
export const BUILTINS: Record<
  string,
  { title: string; summary: string; prompt: string; front: Record<string, string> }
> = {
  housekeeping: {
    title: "Housekeeping",
    summary:
      "Once a day: fetch the repos, move finished worktrees to the trash, close or archive what the config allows",
    prompt: `Run the daily sweep and report what changed:

\`\`\`
bun src/cli.ts sync
\`\`\`

\`wh sync\` fetches every repo's mirror, moves finished worktrees to the trash (never one with changes or
unpushed commits), and closes or archives records only where \`records.auto_close\` or
\`records.archive_after_days\` say so. Its last line is this run's summary; a human reads the session to see
what the machine tidied while they were away.`,
    front: { schedule: "every 24h", harness: "command", command: "bun src/cli.ts sync" },
  },
}
