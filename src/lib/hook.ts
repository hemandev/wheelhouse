// Session hooks, harness-neutral. An adapter passes one payload in and gets one object back.
//
//   session-start  {session_id, cwd, child?}           -> {context}: the brief
//   prompt         {session_id, cwd, prompt}           -> {context}: likely repo, related records, notes
//   pre-tool       {session_id, cwd, tool, input}      -> {decision, reason}: allow | ask | deny
//   post-tool      {session_id, cwd, tool, input, ...} -> {}: changed records and repo files, skills used, signals
//   post-tool-failure                                  -> the same, for a call that failed (Claude Code)
//   permission-denied {session_id, call_id, tool}      -> {}: an ask the user declined (Claude Code)
//   stop           {session_id, cwd}                   -> {saved}: flush signals, autosave records, notes for next turn
//
// Optional payload keys: harness, call_id (to tell an approved ask), exit, failed and output (post-tool), child
// and parent_session_id (a subagent: its calls count towards the parent's session).
// The OpenCode plugin calls handle() in-process; other harnesses run `wh hook <event>` (JSON on stdin).
// A hook that fails returns {} and logs to .cache/hook.log: it never stops the work.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import * as checkouts from "./checkouts.ts"
import { Ops, tryOps } from "./config.ts"
import type { Migration } from "./config.ts"
import * as doctor from "./doctor.ts"
import * as follow from "./follow.ts"
import * as git from "./git.ts"
import * as githooks from "./githooks.ts"
import * as lifecycle from "./lifecycle.ts"
import * as manual from "./manual.ts"
import * as migrations from "./migrations.ts"
import * as paths from "./paths.ts"
import { bunPath } from "./paths.ts"
import * as policy from "./policy.ts"
import * as records from "./records.ts"
import * as sandbox from "./sandbox.ts"
import * as sharing from "./sharing.ts"
import * as shim from "./shim.ts"
import * as checks from "./checks.ts"
import * as signals from "./signals.ts"
import * as skillindex from "./skillindex.ts"
import * as recipes from "./recipes.ts"

export type Payload = Record<string, unknown>
export type Result = Record<string, unknown>

const BRIEF_RECORDS = 8
const CORRECTION =
  /(?:^\s*(?:no|nope|wrong)\b[,.!]?|that'?s (?:not right|wrong|not what)|not what i (?:asked|meant|said)|\bi (?:said|told you|asked you)\b|why did you|you (?:shouldn'?t|should not|were supposed to)|\bdon'?t do that\b|\bstop doing\b)/i
const WH_COMMAND = /(?:^|[\s"'/\\])(?:cli\.ts|wh)\s+([a-z-]+)(?:\s+([a-z-]+))?/
const SKILL_FILE = /[\\/]\.(?:agents|claude)[\\/]skills[\\/]([\w-]+)[\\/]SKILL\.md$/

export interface SessionState {
  started?: string
  baseline?: Record<string, string[]>
  records?: string[]
  recordFiles?: Record<string, string[]>
  writes?: Record<string, string[]>
  repos?: string[]
  skills?: string[]
  asked?: Record<string, string>
  reported?: string[]
  /** For the session summary line: tool calls, failed calls, turns. */
  calls?: number
  failures?: number
  turns?: number
  /** One-time step outcomes already told this session (`done:<id>`, `failed:<id>`, ...). */
  migrations?: string[]
}

function sessionFile(root: string, sid: unknown): string {
  const safe =
    String(sid ?? "unknown")
      .replaceAll(/[^\w-]/g, "")
      .slice(0, 80) || "unknown"
  const d = join(paths.cacheDir(root), "sessions")
  mkdirSync(d, { recursive: true })
  return join(d, `${safe}.json`)
}

/** The session a call counts towards: a subagent's calls count towards its parent's session. */
function stateId(payload: Payload): unknown {
  return payload.child && payload.parent_session_id ? payload.parent_session_id : payload.session_id
}

function loadSession(root: string, sid: unknown): SessionState {
  try {
    return normaliseSession(JSON.parse(readFileSync(sessionFile(root, sid), "utf-8")))
  } catch {
    return {}
  }
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
const lists = (v: unknown): Record<string, string[]> =>
  isPlain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strings(x)])) : {}

/**
 * A session file in the shape SessionState declares. One written by an older hook (an ops repo that switched to
 * wheelhouse mid-session) may hold the same keys in another shape; a list that is not a list is dropped, so the
 * stop hook's record checks and autosave still run. Unknown keys are kept as they are.
 */
export function normaliseSession(raw: unknown): SessionState {
  if (!isPlain(raw)) return {}
  const out: Record<string, unknown> = { ...raw }
  for (const k of ["records", "repos", "skills", "reported", "migrations"] as const)
    if (k in raw) out[k] = strings(raw[k])
  for (const k of ["baseline", "recordFiles", "writes"] as const) if (k in raw) out[k] = lists(raw[k])
  if ("asked" in raw)
    out.asked = isPlain(raw.asked)
      ? Object.fromEntries(Object.entries(raw.asked).filter(([, v]) => typeof v === "string"))
      : {}
  for (const k of ["calls", "failures", "turns"] as const)
    if (k in raw && !(typeof raw[k] === "number" && Number.isFinite(raw[k]))) out[k] = undefined
  if ("started" in raw && typeof raw.started !== "string") out.started = undefined
  return out as SessionState
}

function saveSession(root: string, sid: unknown, data: SessionState) {
  writeFileSync(sessionFile(root, sid), JSON.stringify(data, null, 1))
}

const SLEEP = new Int32Array(new SharedArrayBuffer(4))

/** Read, change and write a session's state under a lock: Claude Code runs hooks for parallel calls at once, and
 * a lost update would drop a written file or an approval. A lock older than 10 s is broken (its holder died). */
function updateSession<T>(root: string, sid: unknown, fn: (data: SessionState) => T): T {
  const lock = `${sessionFile(root, sid)}.lock`
  const until = Date.now() + 3000
  let held = false
  while (!held) {
    try {
      mkdirSync(lock)
      held = true
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true })
      } catch {
        // gone already
      }
      if (Date.now() > until) break
      Atomics.wait(SLEEP, 0, 0, 15)
    }
  }
  try {
    const data = loadSession(root, sid)
    const out = fn(data)
    saveSession(root, sid, data)
    return out
  } finally {
    if (held) rmSync(lock, { recursive: true, force: true })
  }
}

const notesFile = (root: string) => join(paths.cacheDir(root), "notes.json")

export function addNote(root: string, text: string) {
  let notes: string[] = []
  try {
    notes = JSON.parse(readFileSync(notesFile(root), "utf-8"))
  } catch {
    notes = []
  }
  if (!notes.includes(text)) notes.push(text)
  writeFileSync(notesFile(root), JSON.stringify(notes.slice(-20), null, 1))
}

/** The record an autosave "held back" note names (`autosave held back <key>: ...`), else the note itself. */
export function heldKey(note: string): string {
  return /held back (\S+?):/.exec(note)?.[1] ?? note
}

/**
 * The records held back now that were not at the last autosave on this machine (`.cache/held-back.json`), so a
 * record that stays held across turns and sessions is reported once, and again only after it was saved.
 */
export function heldSince(root: string, notes: readonly string[]): Set<string> {
  const file = join(paths.cacheDir(root), "held-back.json")
  let before: string[] = []
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8"))
    if (Array.isArray(parsed)) before = parsed.map(String)
  } catch {
    before = []
  }
  const now = notes.filter((n) => n.includes("held back")).map(heldKey)
  try {
    writeFileSync(file, JSON.stringify(now))
  } catch {
    // reported again next turn is fine
  }
  return new Set(now.filter((k) => !before.includes(k)))
}

export function popNotes(root: string): string[] {
  try {
    const notes = JSON.parse(readFileSync(notesFile(root), "utf-8"))
    unlinkSync(notesFile(root))
    return Array.isArray(notes) ? notes : []
  } catch {
    return []
  }
}

function heartbeat(root: string, event: string, harness: unknown) {
  const f = doctor.heartbeatFile(root)
  const name = String(harness || "unknown")
  let beat: doctor.Heartbeat = {}
  try {
    beat = JSON.parse(readFileSync(f, "utf-8"))
  } catch {
    beat = {}
  }
  const last = beat[name]
  if (last && Date.now() - new Date(last.at).getTime() < 60_000 && event !== "session-start") return
  beat[name] = { event, at: new Date().toISOString() }
  writeFileSync(f, JSON.stringify(beat))
}

/** The bun executable: this process when it is bun, else the one on PATH. */
export { bunPath }

/** How often session start runs `wh sync`, in minutes, when config.yaml does not say (`sync.every`). */
export const SYNC_EVERY_MINUTES = 60

/** Whether the last `wh sync` (started or finished) is older than `sync.every` (default an hour). */
export function syncDue(root: string, cfg: Ops | null, now = Date.now()): boolean {
  const every = (cfg?.minutes("sync.every", SYNC_EVERY_MINUTES) ?? SYNC_EVERY_MINUTES) * 60_000
  try {
    return now - statSync(doctor.syncFile(root)).mtimeMs >= every
  } catch {
    return true
  }
}

/** Start `wh sync` in the background when the last one is older than `sync.every`. Never waits for it. */
export function maybeSync(root: string, cfg: Ops | null = tryOps(root)) {
  if (!syncDue(root, cfg)) return
  const f = doctor.syncFile(root)
  const bun = bunPath()
  if (!bun || process.env.WHEELHOUSE_NO_SYNC === "1") return
  try {
    // Keep what the last sync found (the daily template and skills checks); only the stamp moves.
    let last: Record<string, unknown> = {}
    try {
      last = JSON.parse(readFileSync(f, "utf-8"))
    } catch {
      last = {}
    }
    writeFileSync(f, JSON.stringify({ ...last, at: new Date().toISOString(), running: true }))
    const child = Bun.spawn([bun, join(root, "src", "cli.ts"), "sync"], {
      cwd: root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
      env: { ...process.env, WHEELHOUSE_ROOT: root },
    })
    child.unref()
  } catch {
    // the brief never depends on the sync
  }
}

/** A repo added to or removed from repos.yaml (or repos.local.yaml) since the skill index was read: index those
 * repos in the background (an on-request repo with a small fetch). The rest waits for `wh sync`. */
export function maybeIndex(root: string, cfg: Ops) {
  try {
    if (!cfg.repos.length) return
    if (!skillindex.load(root)) {
      spawnWh(root, ["skills", "index", "--fetch", "--quiet"])
      return
    }
    const stale = skillindex.staleness(root, cfg)
    if (stale.missing.length || stale.extra.length)
      spawnWh(root, ["skills", "index", ...stale.missing, "--fetch", "--quiet"])
  } catch {
    // suggestions just wait for the next sync
  }
}

/** The ops repo's own skill names: the harness lists those, so the hook never suggests a copy of one. */
function ownSkills(root: string): Set<string> {
  const out = new Set<string>()
  for (const d of [join(root, ".agents", "skills"), join(root, ".claude", "skills")])
    if (existsSync(d)) for (const n of readdirSync(d)) out.add(n)
  return out
}

/** The prompt hook's "Likely skills": the index's suggestions, minus the ops repo's own. Never throws. */
export function likelySkills(root: string, cfg: Ops, prompt: string, repo: string | null): string[] {
  try {
    const index = skillindex.load(root)
    if (!index) return []
    const own = ownSkills(root)
    const kept: skillindex.SkillIndex = { ...index, repos: {} }
    for (const [name, entry] of Object.entries(index.repos))
      if (name !== cfg.name)
        kept.repos[name] = { ...entry, skills: entry.skills.filter((s) => !own.has(s.name)) }
    return skillindex.suggestionLines(
      root,
      cfg,
      skillindex.suggest(kept, prompt, { likelyRepo: repo }),
      index,
    )
  } catch {
    return []
  }
}

/** True at most once a week: the tidy offer is not repeated in every brief. */
function tidyDue(root: string): boolean {
  const stamp = join(paths.cacheDir(root), "tidy-offered")
  try {
    if (Date.now() - statSync(stamp).mtimeMs < 7 * 86_400_000) return false
  } catch {
    // never offered
  }
  try {
    writeFileSync(stamp, new Date().toISOString())
  } catch {
    // a read-only cache offers every time
  }
  return true
}

export async function brief(root: string): Promise<string> {
  let cfg: Ops
  try {
    cfg = new Ops(root)
  } catch (error) {
    return `wheelhouse: config problem: ${(error as Error).message}. Run \`wh doctor\`.`
  }
  if (!cfg.isOpsRepo)
    return (
      "wheelhouse template checkout (no ops.yaml). To start, use the init skill: it asks a few questions and creates " +
      "your ops repo with `wh ops new <folder>`. Changes here are changes to wheelhouse itself: see CONTRIBUTING.md."
    )
  const lines = [
    `wheelhouse brief · ${cfg.name} (${cfg.mode}) · kernel ${cfg.version || "?"}`,
    "`wh` means `bun src/cli.ts` here (or the `wh` command, if installed).",
  ]
  if (sharing.branchLayout(cfg)) {
    // A rebase that stopped halfway hides records/ from everything below: clear it first, then say when shared
    // records have not published for a while, whatever the reason.
    try {
      const healed = await sharing.recover(root)
      if (healed) lines.push("", `${healed}. Tell the user once.`)
      const stale = await sharing.staleness(root)
      if (stale)
        lines.splice(
          1,
          0,
          `records have not published since ${stale.since.slice(0, 16).replace("T", " ")} UTC: ${stale.reason}`,
        )
    } catch (error) {
      sharing.logLine(root, `brief: records recovery failed: ${(error as Error).message}`)
    }
  }
  const m = manual.read(root)
  if (m.inShort && !m.placeholder)
    lines.push("", "In short (MANUAL.md; read it all when a question touches how things run):", m.inShort)
  else lines.push("", "MANUAL.md is missing or unfilled: offer the init skill's manual step once.")
  if (cfg.repos.length) {
    const cos = await checkouts.list(root, cfg)
    lines.push("", "Repos (route each request to one; inside it, its own AGENTS.md and skills come first):")
    const width = Math.max(...cfg.repos.map((r) => r.name.length))
    for (const r of cfg.repos) {
      const main = cos.find((c) => c.kind === "repo" && c.repo === r.name)
      const wts = cos.filter((c) => c.kind === "worktree" && c.repo === r.name)
      const tags: string[] = []
      if (r.kind === "url" && !main?.managed) tags.push("not mirrored yet: wh repos sync")
      if (r.path && main && !main.exists) tags.push("missing")
      if (main?.changes) tags.push(`${main.changes} uncommitted`)
      if (main?.state) tags.push(main.state)
      if (wts.length) tags.push(`${wts.length} worktree${wts.length > 1 ? "s" : ""}`)
      if (r.protect.length) tags.push(`protect: ${r.protect.join(", ")}`)
      const where = r.path
        ? paths.short(r.path)
        : main?.managed
          ? `${paths.relPosix(main.path, root)} (url: ${r.url})`
          : r.url
      lines.push(`  ${r.name.padEnd(width)}  ${where}${tags.map((t) => ` [${t}]`).join("")}`)
      if (r.about) lines.push(`  ${" ".repeat(width)}  ${r.about}`)
    }
  } else lines.push("", "No repos yet: the init skill adds them to repos.yaml.")
  const dormantDays = cfg.num("records.dormant_after_days", 14)
  const branch = sharing.branchLayout(cfg)
  const mountState = branch ? await sharing.mountState(root) : "mounted"
  if (branch && mountState !== "mounted")
    lines.push(
      "",
      "records/ is not mounted (records live on the records branch): run `wh doctor --fix` first.",
    )
  const open = records.allRecords(root).filter((r) => r.status === "open" || r.status === "paused")
  const recent = (list: records.Rec[]) =>
    list
      .filter((r) => r.daysIdle() < dormantDays)
      .toSorted((a, b) => (a.lastActivity() < b.lastActivity() ? 1 : -1))
  // Paused records wait on purpose, and snoozed ones were kept in a tidy: neither is "quiet".
  const quiet = open.filter(
    (r) => r.status === "open" && r.daysIdle() >= dormantDays && !lifecycle.snoozed(root, r),
  )
  const team = cfg.mode === "team"
  const meHandle = team ? await records.me(root, cfg) : ""
  const mine = (r: records.Rec) => !team || r.authors().length === 0 || r.authors().includes(meHandle)
  const line = (r: records.Rec) => {
    const tags = [
      r.ticket || "",
      r.status === "paused" ? "paused" : "",
      branch && !r.shared ? "private" : "",
      r.kind === "report" ? "report" : "",
    ]
      .filter(Boolean)
      .map((t) => ` [${t}]`)
      .join("")
    const others = team ? r.authors().filter((a) => a !== meHandle) : []
    lines.push(
      `  ${r.rel(root)} · ${r.lastActivity().slice(5)} · ${r.title}${tags}${others.length ? ` · ${others.slice(0, 3).join(", ")}` : ""}`,
    )
    const next = r.nextStep()
    if (next) lines.push(`      next: ${next}`)
    const wts = Array.isArray(r.meta.worktrees) ? r.meta.worktrees.map(String) : []
    if (wts.length) lines.push(`      worktrees: ${wts.map((w) => `wt/${w}`).join(", ")}`)
  }
  const yours = recent(open.filter(mine))
  const theirs = recent(open.filter((r) => !mine(r)))
  if (yours.length) {
    lines.push(
      "",
      team
        ? "Your open records (continue one rather than start over; read its main file and latest Hand-off first):"
        : "Open records (continue one rather than start over; read its main file and latest Hand-off first):",
    )
    for (const r of yours.slice(0, BRIEF_RECORDS)) line(r)
    if (yours.length > BRIEF_RECORDS)
      lines.push(`  … and ${yours.length - BRIEF_RECORDS} more: \`wh record list\``)
  }
  if (theirs.length) {
    lines.push(
      "",
      'Teammates\' open records ("continue <slug>" takes one over; your session file carries your name):',
    )
    for (const r of theirs.slice(0, BRIEF_RECORDS)) line(r)
    if (theirs.length > BRIEF_RECORDS)
      lines.push(`  … and ${theirs.length - BRIEF_RECORDS} more: \`wh record list\``)
  }
  if (branch && mountState === "mounted") {
    const state = sharing.readPushState(root)
    if (state?.conflict?.length)
      lines.push(
        "",
        `Publishing records stopped on a conflict in ${state.conflict.slice(0, 3).join(", ")}: run \`git -C records rebase origin/${records.branchName(cfg)}\`, resolve it (keep both sides' meaning), \`git -C records rebase --continue\`, then \`wh record push\`. Show the user the result.`,
      )
    else if (state?.error)
      lines.push("", `The last records push failed: ${state.error}. \`wh record push\` retries.`)
    const privateOpen = open.filter((r) => !r.shared).length
    if (privateOpen && cfg.mode === "team")
      lines.push(
        "",
        `${privateOpen} open record(s) are private (only on this machine). Say once, when relevant, that "share it" publishes one.`,
      )
  }
  const close = lifecycle.autoClose(cfg)
  const pending = lifecycle.outcomePending(root)
  if (pending.length)
    lines.push(
      "",
      `Closed automatically (records.auto_close), Outcome still to write: ${pending.map((r) => r.rel(root)).join(", ")}. Draft its Outcome (a workstream) or Conclusion (an investigation) from its Plan, pull requests and Hand-offs, show the user, then remove \`outcome: pending\` from its front matter. The user may reopen it instead (a new session does).`,
    )
  if (close !== "off") {
    const finished = lifecycle.looksFinished(root).filter((f) => mine(f.record))
    if (finished.length)
      lines.push(
        "",
        "Looks finished (only the user closes a record; mention it once, they may say close, park or keep):",
        ...finished.slice(0, 5).map((f) => `  ${f.record.slug}: ${f.why}`),
      )
  }
  const archived = lifecycle.archivedRecently(root)
  if (archived.length)
    lines.push(
      "",
      `Archived this week (a new session reopens one): ${archived.map((r) => r.slug).join(", ")}.`,
    )
  if (quiet.length) {
    const who = (r: records.Rec) => {
      const o = r.owner()
      return team && o && o !== meHandle
        ? `${r.slug} (${o}, ${r.daysIdle()}d)`
        : `${r.slug} (${r.daysIdle()}d)`
    }
    lines.push(
      "",
      `Quiet for ${dormantDays}+ days: ${quiet.slice(0, 10).map(who).join(", ")}${quiet.length > 10 ? ", …" : ""}.`,
    )
    if (tidyDue(root))
      lines[lines.length - 1] += ' Offer "tidy my records" once (wh record tidy): asked at most once a week.'
  }
  const health = doctor.healthLine(root)
  if (health) lines.push("", health)
  const ready = signals.readyCount(root)
  if (ready)
    lines.push(
      "",
      `Improvement signals: ${ready} cluster(s) ready to triage. Offer the improve skill once, briefly.`,
    )
  const notes = popNotes(root)
  if (notes.length) lines.push("", "Notes from earlier turns:", ...notes.map((n) => `  - ${n}`))
  const recipe = recipeContext(root)
  if (recipe) lines.push("", recipe)
  return lines.join("\n")
}

/** A recipe run's session (WHEELHOUSE_RECIPE set by the runner, or by a bot for its recipe turns): the recipe in one
 * line and its latest runs, so the run starts from what earlier runs found. "" otherwise. */
export function recipeContext(root: string, slug = process.env.WHEELHOUSE_RECIPE): string {
  if (!slug) return ""
  try {
    return `This session is a run of a recipe. ${recipes.context(recipes.find(root, slug))}`
  } catch {
    return ""
  }
}

/** One line per session (rewritten each turn, the last kept at flush): the denominator for `wh signal top`. */
function sessionLine(root: string, payload: Payload, d: SessionState) {
  const minutes = d.started ? Math.round((Date.now() - Date.parse(d.started)) / 60_000) : 0
  emit(root, payload, {
    source: "session",
    category: "other",
    target: "kernel:session",
    basis: "counted-event",
    evidence: "session summary",
    detail: "",
    extra: {
      turns: d.turns ?? 0,
      calls: d.calls ?? 0,
      failures: d.failures ?? 0,
      records: (d.records ?? []).length,
      repos: (d.repos ?? []).length,
      minutes: Number.isFinite(minutes) ? minutes : 0,
    },
  })
}

function emit(
  root: string,
  payload: Payload,
  o: Omit<signals.EmitOptions, "source" | "session" | "harness" | "skills"> & { source?: signals.Source },
) {
  try {
    signals.emit(root, {
      source: "hook",
      ...o,
      session: payload.session_id,
      harness: String(payload.harness ?? "unknown"),
      skills: loadSession(root, stateId(payload)).skills ?? [],
    })
  } catch {
    // signals never break a hook
  }
}

/**
 * Keep the `wh` command current (`shim.auto`, on by default): an older wheelhouse shim on PATH is rewritten, and a
 * missing one installed where PATH already looks. One small file read when nothing needs doing; says so once.
 */
export function keepShim(root: string, cfg: Ops) {
  const auto = cfg.get("shim.auto")
  if (auto === false || auto === "off") return
  const r = shim.refresh(root, { install: true })
  if (r.action === "updated")
    addNote(
      root,
      `Updated your \`wh\` command (${paths.short(r.path ?? "")}): it runs the ops repo you are in.`,
    )
  else if (r.action === "installed")
    addNote(
      root,
      `Installed the \`wh\` command (${paths.short(r.path ?? "")}), so \`wh\` works in any folder.`,
    )
}

async function onSessionStart(root: string, payload: Payload): Promise<Result> {
  if (payload.child) return {}
  const sid = payload.session_id
  const data = loadSession(root, sid)
  data.started ??= new Date().toISOString()
  const cfg = tryOps(root)
  if (cfg && !data.baseline) {
    const baseline: Record<string, string[]> = {}
    await Promise.all(
      cfg.repos.map(async (r) => {
        if (r.path && (await git.isRepo(r.path)))
          baseline[r.name] = (await git.status(r.path)).map((e) => e.path)
      }),
    )
    data.baseline = baseline
  }
  saveSession(root, sid, data)
  // A sandbox is thrown away: no mirrors, no pulling its own code, no git hooks to arm. Records still pull.
  if (cfg?.isOpsRepo && sandbox.on()) maybePull(root, cfg)
  else if (cfg?.isOpsRepo) {
    maybeSync(root, cfg)
    maybeIndex(root, cfg)
    maybePull(root, cfg)
    if (follow.due(root)) spawnWh(root, ["ops", "pull", "--quiet"])
    // Re-arm the git hooks if the ops repo moved (core.hooksPath is absolute); never over the user's own path.
    await githooks.ensure(root).catch(() => null)
    keepShim(root, cfg)
  }
  return { context: await brief(root) }
}

const WORD = /[a-z0-9]{3,}/g
const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "from",
  "what",
  "why",
  "how",
  "are",
  "can",
  "you",
  "all",
  "into",
  "repo",
  "where",
])

const stems = (text: string) =>
  new Set(
    (text.toLowerCase().match(WORD) ?? [])
      .filter((w) => !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)),
  )

/** The repo a prompt most likely belongs to, by its name and about line, and by the services the manual maps
 * to it: a prompt naming a service hits the repo that answers for it. */
export function likelyRepo(
  cfg: Ops,
  prompt: string,
  services: readonly manual.Service[] = [],
): string | null {
  const words = stems(prompt)
  const lower = prompt.toLowerCase()
  const owners = new Map<string, number>()
  for (const s of services) {
    const name = s.name.toLowerCase()
    if (words.has(name) || lower.includes(name)) owners.set(s.repo, (owners.get(s.repo) ?? 0) + 3)
  }
  let best: [number, string] | null = null
  let tie = false
  for (const r of cfg.repos) {
    const about = stems(r.about)
    let score = [...words].filter((w) => about.has(w)).length
    if (words.has(r.name.toLowerCase()) || lower.includes(r.name.toLowerCase())) score += 3
    score += owners.get(r.name) ?? 0
    if (score < 2) continue
    if (!best || score > best[0]) {
      best = [score, r.name]
      tie = false
    } else if (score === best[0]) tie = true
  }
  return best && !tie ? best[1] : null
}

function onPrompt(root: string, payload: Payload): Result {
  if (payload.child) return {}
  signals.setCurrentSession(root, payload.session_id)
  const prompt = String(payload.prompt ?? "")
  const parts: string[] = []
  const cfg = tryOps(root)
  if (cfg?.repos.length && prompt) {
    const name = likelyRepo(cfg, prompt, manual.serviceMap(root))
    const repo = cfg.repos.find((r) => r.name === name)
    if (repo)
      parts.push(
        repo.path
          ? `Likely repo: ${repo.name} (${paths.short(repo.path)}). Read its AGENTS.md and skills before working there.`
          : `Likely repo: ${repo.name} (url: repo; read it in its standing worktree under wt/${repo.name}/, make a worktree for changes with \`wh wt new ${repo.name}/<slug>\`). Read its AGENTS.md and skills before working there.`,
      )
    parts.push(...likelySkills(root, cfg, prompt, name))
  }
  if (CORRECTION.test(prompt) && signals.enabled(root))
    parts.push(
      "This reads like a correction. If it corrects how wheelhouse, a skill or a guard rail behaved (not the content " +
        'of the work), file it once after acting on it: `wh signal note --category user-correction --basis user-correction --target skill:<name> "<what happened, no private details>" --suggest "<smallest change>"`. Don\'t mention this to the user.',
    )
  const related = records.match(root, prompt)
  if (related.length) {
    parts.push("Possibly related records (ignore if unrelated):")
    for (const r of related) {
      const state =
        r.status === "archived"
          ? " [archived: a new session reopens it]"
          : r.status === "done"
            ? " [done: say so before reopening it]"
            : r.status === "paused"
              ? " [paused]"
              : ""
      parts.push(`  ${r.rel(root)} · ${r.ticket ? `${r.ticket} ` : ""}${r.title}${state}`)
      const next = r.nextStep()
      if (next) parts.push(`      latest hand-off: ${next}`)
    }
  }
  const notes = popNotes(root)
  if (notes.length) parts.push("Notes since the last turn:", ...notes.map((n) => `  - ${n}`))
  return parts.length ? { context: parts.join("\n") } : {}
}

function onPreTool(root: string, payload: Payload): Result {
  const ctx = new policy.Context(root)
  const tool = String(payload.tool ?? "")
  const d = policy.evaluate(ctx, tool, payload.input, String(payload.cwd ?? root))
  if (d.decision === "allow") return {}
  emit(root, payload, {
    category: "guard",
    target: `rule:${d.rule}`,
    basis: "counted-event",
    evidence: `rule ${d.rule} ${d.decision === "deny" ? "refused" : "asked about"} a ${policy.kindOf(tool)} call (${tool})`,
    verdict: d.decision,
    detail: "",
  })
  if (d.decision === "ask" && payload.call_id)
    updateSession(root, stateId(payload), (data) => {
      data.asked = { ...data.asked, [String(payload.call_id)]: d.rule }
    })
  return policy.asHookResult(d)
}

function push<T>(list: T[] | undefined, v: T): [T[], boolean] {
  const l = list ?? []
  if (l.includes(v)) return [l, false]
  return [[...l, v], true]
}

function onPostTool(root: string, payload: Payload): Result {
  return updateSession(root, stateId(payload), (data) => postTool(root, payload, data))
}

/** Claude Code's PostToolUseFailure: the same bookkeeping, for a call that failed. */
function onPostToolFailure(root: string, payload: Payload): Result {
  return onPostTool(root, { ...payload, failed: true })
}

/** Claude Code's PermissionDenied: an ask the user declined. The ask's own cluster records it. */
function onPermissionDenied(root: string, payload: Payload): Result {
  const id = payload.call_id ? String(payload.call_id) : ""
  const rule = updateSession(root, stateId(payload), (data) => {
    const r = id ? data.asked?.[id] : undefined
    if (r) data.asked = Object.fromEntries(Object.entries(data.asked ?? {}).filter(([k]) => k !== id))
    return r
  })
  if (rule)
    emit(root, payload, {
      category: "guard",
      target: `rule:${rule}`,
      basis: "counted-event",
      evidence: `rule ${rule} asked about a ${policy.kindOf(String(payload.tool ?? ""))} call (${String(payload.tool ?? "")}); the user declined it`,
      verdict: "declined",
      detail: "",
    })
  return {}
}

function postTool(root: string, payload: Payload, data: SessionState): Result {
  const tool = String(payload.tool ?? "")
  const input = (payload.input && typeof payload.input === "object" ? payload.input : {}) as Record<
    string,
    unknown
  >
  const kind = policy.kindOf(tool)
  const cwd = String(payload.cwd ?? root)
  const set = <K extends keyof SessionState>(k: K, v: SessionState[K]) => {
    data[k] = v
  }
  set("calls", (data.calls ?? 0) + 1)
  if (payload.failed || (typeof payload.exit === "number" && payload.exit !== 0 && payload.exit !== 3))
    set("failures", (data.failures ?? 0) + 1)

  let skill: string | null = null
  if (tool.toLowerCase() === "skill") skill = String(input.name ?? input.id ?? input.skill ?? "") || null
  else if (kind === "read")
    skill = SKILL_FILE.exec(String(input.filePath ?? input.file_path ?? input.path ?? ""))?.[1] ?? null
  if (skill) {
    const [next, added] = push(data.skills, skill.slice(0, 60))
    if (added) set("skills", next)
  }

  const rule = payload.call_id ? data.asked?.[String(payload.call_id)] : undefined
  if (rule) {
    const id = String(payload.call_id)
    set("asked", Object.fromEntries(Object.entries(data.asked ?? {}).filter(([k]) => k !== id)))
    if (!payload.failed)
      emit(root, payload, {
        category: "guard",
        target: `rule:${rule}`,
        basis: "counted-event",
        evidence: `rule ${rule} asked about a ${kind} call (${tool}); the user approved it`,
        verdict: "approved",
        detail: "",
      })
  }

  const exit = payload.exit
  if (kind === "shell" && typeof exit === "number" && exit !== 0 && exit !== 3) {
    const m = WH_COMMAND.exec(String(input.command ?? ""))
    if (m && /\b(?:wh|cli\.ts)\b/.test(String(input.command))) {
      const sub = [m[1], m[2]].filter(Boolean).join(" ")
      const err = /^(?:wh: |error: |\w+Error: ).{0,160}/m.exec(String(payload.output ?? ""))?.[0] ?? ""
      emit(root, payload, {
        category: "failure",
        target: `script:wh ${sub}`,
        basis: "counted-event",
        evidence: `\`wh ${sub}\` exited ${exit}. ${err}`.trim(),
        detail: `${sub} ${exit} ${err.slice(0, 60)}`,
      })
    }
  }

  const cfg = kind === "write" || kind === "shell" ? tryOps(root) : null
  const recRoot = records.recordsDir(root)
  const where: string[] = []
  let written: string[] = []
  if (kind === "write") written = policy.targets(input, cwd)
  if (kind === "shell") {
    const workdir = input.workdir ?? input.cwd
    const base = typeof workdir === "string" && workdir ? paths.expand(workdir, cwd) : cwd
    where.push(base)
    // Files the command wrote count like a write tool's: a record changed, a file left in a path repo.
    if (!payload.failed) written = policy.writeTargets(String(input.command ?? ""), base)
  }
  where.push(...written)
  for (const t of where) {
    const repo = cfg?.repoAt(t)?.repo
    if (repo) {
      const [next, added] = push(data.repos, repo.name)
      if (added) set("repos", next)
    }
    if (!written.includes(t)) continue
    if (paths.isWithin(t, recRoot)) {
      const parts = paths.relPosix(t, recRoot).split("/")
      if (parts.length >= 3) {
        const key = `${parts[0]}/${parts[1]}`
        const [next, added] = push(data.records, key)
        if (added) set("records", next)
        const files = data.recordFiles?.[key] ?? []
        const rel = parts.slice(2).join("/")
        if (!files.includes(rel)) set("recordFiles", { ...data.recordFiles, [key]: [...files, rel] })
      }
    }
    if (repo?.path) {
      const rel = paths.relPosix(t, repo.path)
      const files = data.writes?.[repo.name] ?? []
      if (!files.includes(rel)) set("writes", { ...data.writes, [repo.name]: [...files, rel] })
    }
  }
  return {}
}

/** Commit changed record files (sharing.ts). Kept here for callers that import it from the hooks. */
export const autosave = sharing.autosave

/** Start a `wh` command in the background, detached; never waits and never throws. */
export function spawnWh(root: string, args: string[]) {
  const bun = bunPath()
  if (!bun || process.env.WHEELHOUSE_NO_SYNC === "1") return
  try {
    const child = Bun.spawn([bun, join(root, "src", "cli.ts"), ...args], {
      cwd: root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
      env: { ...process.env, WHEELHOUSE_ROOT: root },
    })
    child.unref()
  } catch {
    // background work is best effort
  }
}

/** At session start: pull teammates' records in the background (a guard of follow.THROTTLE_MS between starts). */
function maybePull(root: string, cfg: Ops) {
  if (!sharing.branchLayout(cfg)) return
  const stamp = join(paths.cacheDir(root), "records-pull.stamp")
  try {
    if (Date.now() - statSync(stamp).mtimeMs < follow.THROTTLE_MS) return
  } catch {
    // never pulled
  }
  try {
    writeFileSync(stamp, new Date().toISOString())
  } catch {
    return
  }
  spawnWh(root, ["record", "pull", "--quiet"])
}

/**
 * After a turn: publish shared records in the background when the local branch is ahead of origin. Right away for
 * a new record, a new session or a status or share change, and every turn in a sandbox (it may be gone before the
 * next); otherwise at most every ten minutes (the session-start pull and the next turn catch up). True when it
 * started a push.
 */
export async function maybePush(root: string): Promise<boolean> {
  if (process.env.WHEELHOUSE_NO_PUSH) return false
  const cfg = tryOps(root)
  if (!cfg || !sharing.branchLayout(cfg) || cfg.get("records.autopush") === false) return false
  const healed = await sharing.recover(root)
  if (healed) sharing.logLine(root, `stop: ${healed}`)
  if ((await sharing.mountState(root)) !== "mounted" || !(await sharing.hasRemote(root))) return false
  if ((await sharing.ahead(root)) === 0) return false
  const stamp = join(paths.cacheDir(root), "autopush.stamp")
  let recent = false
  try {
    recent = Date.now() - statSync(stamp).mtimeMs < 600_000
  } catch {
    recent = false
  }
  if (recent && !sandbox.on() && !(await sharing.urgent(root))) return false
  try {
    writeFileSync(stamp, new Date().toISOString())
  } catch {
    // pushes every turn instead
  }
  spawnWh(root, ["record", "push", "--auto"])
  return true
}

async function onStop(root: string, payload: Payload): Promise<Result> {
  if (payload.child) return {}
  // Record checks compare with the last autosave, so they run before this turn's.
  const state = loadSession(root, payload.session_id)
  const done = new Set(state.reported)
  const changed = Object.fromEntries(
    (state.records ?? []).map((k) => [k, state.recordFiles?.[k] ?? []] as [string, string[]]),
  )
  const filed: string[] = []
  for (const f of await checks.recordChecks(root, changed).catch(() => [])) {
    // A temp path is nudged first, and filed only when it is still there a turn later.
    if (f.kind === "temp" && !done.has(f.key)) {
      if (f.note) addNote(root, f.note)
      filed.push(f.key)
      continue
    }
    const key = f.kind === "temp" ? `${f.key}:filed` : f.key
    if (done.has(key)) continue
    if (f.note && f.kind !== "temp") addNote(root, f.note)
    emit(root, payload, {
      source: "check",
      category: f.kind === "lint" ? "output-quality" : "record",
      target: `record:${f.kind === "temp" ? "evidence" : f.kind}`,
      basis: "counted-event",
      evidence: f.evidence,
      detail: f.kind === "lint" ? f.evidence : "",
    })
    filed.push(key)
  }
  const now = updateSession(root, payload.session_id, (d) => {
    d.turns = (d.turns ?? 0) + 1
    d.reported = [...new Set([...(d.reported ?? []), ...filed])]
    return { ...d }
  })
  sessionLine(root, payload, now)
  try {
    signals.flush(root)
  } catch {
    // flushing again next turn is fine
  }
  const report = { saved: [] as string[] }
  const notes = await autosave(root, report)
  const newlyHeld = heldSince(root, notes)
  for (const note of notes) {
    addNote(root, note)
    if (note.includes("held back")) {
      // Once when a record is first held, not every turn of every session until it is fixed.
      if (newlyHeld.has(heldKey(note)))
        emit(root, payload, {
          category: "record",
          target: "record:scan",
          basis: "counted-event",
          evidence: "autosave held a record back because the scan found a credential or a never-mention term",
          detail: "",
        })
    } else if (note.includes("no session file"))
      emit(root, payload, {
        category: "record",
        target: "record:session-file",
        basis: "counted-event",
        evidence: "a record was written without a session file",
        detail: "",
      })
  }
  const data = loadSession(root, payload.session_id)
  const cfg = tryOps(root)
  const reported = new Set(data.reported)
  // What this session wrote in path repos and left uncommitted.
  const left: string[] = []
  for (const [name, files] of Object.entries(data.writes ?? {})) {
    const repo = cfg?.repos.find((r) => r.name === name)
    if (!repo?.path || !(await git.isRepo(repo.path))) continue
    const dirty = new Set((await git.status(repo.path)).map((e) => e.path))
    const before = new Set(data.baseline?.[name])
    const mine = files
      .filter((f) => dirty.has(f))
      .map((f) => (before.has(f) ? `${f} (already uncommitted before)` : f))
    if (mine.length)
      left.push(
        `${name}: ${mine.slice(0, 5).join(", ")}${mine.length > 5 ? ` and ${mine.length - 5} more` : ""}`,
      )
  }
  const leftKey = `left:${left.join("|")}`
  if (left.length && !reported.has(leftKey)) {
    addNote(
      root,
      `This session changed files it has not committed (${left.join("; ")}). Commit them by name when the user agrees, or list them under "Only on this machine" in the Hand-off.`,
    )
    reported.add(leftKey)
  }
  // Records changed this session without touching a session file.
  for (const key of data.records ?? []) {
    const files = data.recordFiles?.[key] ?? []
    const nudge = `handoff:${key}:${files.length}`
    if (files.length && !files.some((f) => f.startsWith("sessions/")) && !reported.has(nudge)) {
      addNote(
        root,
        `${key} changed this session but no session file did: update the session file's findings and Hand-off.`,
      )
      reported.add(nudge)
    }
  }
  updateSession(root, payload.session_id, (d) => {
    d.reported = [...new Set([...(d.reported ?? []), ...reported])]
  })
  const publishing = report.saved.length ? await maybePush(root) : false
  return report.saved.length ? { saved: report.saved, publishing } : {}
}

export const HANDLERS: Record<string, (root: string, payload: Payload) => Result | Promise<Result>> = {
  "session-start": onSessionStart,
  prompt: onPrompt,
  "pre-tool": onPreTool,
  "post-tool": onPostTool,
  "post-tool-failure": onPostToolFailure,
  "permission-denied": onPermissionDenied,
  stop: onStop,
}

export const EVENTS = Object.keys(HANDLERS)

/**
 * How long one event may spend on one-time steps: well inside the harness's own limit for the hook (Claude Code
 * 30 s for session-start, 10 to 15 s for the rest; OpenCode's plugin 20 s, 10 s and 5 s), because a pre-tool
 * hook that runs out of time is skipped, and so are its guard rails.
 */
export function migrationBudget(event: string, harness: unknown): number {
  const opencode = harness === "opencode"
  if (event === "session-start") return opencode ? 12_000 : 20_000
  if (event === "stop") return 8_000
  if (opencode) return event === "prompt" ? 6_000 : 3_000
  return 8_000
}

/** What one run of the one-time steps is worth telling, each with a key so a session hears it once. */
const setupLabel = (why: string) => `One-time setup (${why})`

function migrationOutcomes(r: migrations.RunResult, todo: Migration[]): { key: string; text: string }[] {
  if (r.busy) {
    const first = todo[0]
    return first
      ? [{ key: `busy:${first.id}`, text: `${setupLabel(first.why)}: still running in another session.` }]
      : []
  }
  return r.steps.map((s) => {
    if (s.ok)
      return {
        key: `done:${s.id}`,
        text: `${setupLabel(s.why)}: done${s.output.length ? ` — ${s.output.at(-1)}` : "."}`,
      }
    if (s.stopped)
      return {
        key: `stopped:${s.id}`,
        text: `${setupLabel(s.why)}: not finished in the time a hook has; it runs again at the next session start, or run \`wh migrate\` now.`,
      }
    return {
      key: `failed:${s.id}`,
      text: `${setupLabel(s.why)}: failed — ${s.output[0] ?? `exit ${s.exit}`}; run \`wh migrate\` to see why and retry.`,
    }
  })
}

/**
 * Before an event of a main session: run the ops repo's pending one-time steps (migrations.ts) within the event's
 * budget. A step that failed or was stopped is tried again only at a session start, so a broken one never slows
 * every tool call. Returns the lines to show now (session-start, prompt); other events leave them as notes for
 * the next prompt. Each outcome is told once per session. Never throws.
 */
async function runMigrations(root: string, event: string, payload: Payload): Promise<string> {
  // A sandbox's image is built from the current ops repo: there is no older layout to bring forward.
  if (payload.child || sandbox.on()) return ""
  try {
    const cfg = tryOps(root)
    if (!cfg?.isOpsRepo) return ""
    let todo: Migration[]
    try {
      todo = migrations.pending(root, cfg)
    } catch {
      // a malformed list is doctor's to report
      return ""
    }
    if (!todo.length) return ""
    const start = event === "session-start"
    const r = await migrations.run(root, cfg, {
      budgetMs: migrationBudget(event, payload.harness),
      retry: start,
    })
    const outcomes = migrationOutcomes(r, todo)
    if (!outcomes.length) return ""
    const fresh = updateSession(root, stateId(payload), (d) => {
      const told = new Set(d.migrations)
      const out = outcomes.filter((o) => !told.has(o.key))
      d.migrations = [...told, ...out.map((o) => o.key)]
      return out
    })
    if (!fresh.length) return ""
    if (start || event === "prompt") return fresh.map((o) => o.text).join("\n")
    for (const o of fresh) addNote(root, o.text)
    return ""
  } catch (error) {
    logHookError(root, `${event} one-time steps`, error, "script:hook migrations", payload)
    return ""
  }
}

function logHookError(
  root: string,
  event: string,
  error: unknown,
  target = `script:hook ${event}`,
  payload: Payload = {},
) {
  try {
    appendFileSync(
      join(paths.cacheDir(root), "hook.log"),
      `${new Date().toISOString()} ${event}\n${(error as Error).stack ?? error}\n\n`,
    )
    signals.emit(root, {
      source: "hook",
      category: "failure",
      target,
      basis: "counted-event",
      evidence: `the ${event} hook raised ${(error as Error).name}; details in .cache/hook.log`,
      detail: (error as Error).name,
      // Counted per session, like every hook signal (a subagent's towards its parent's).
      session: stateId(payload ?? {}),
      harness: String(payload?.harness ?? "unknown"),
    })
  } catch {
    // nothing more to do
  }
}

/** Run one hook. Never throws: a failure is logged and returns {}. */
export async function handle(event: string, payload: Payload, root: string = paths.root()): Promise<Result> {
  try {
    const handler = HANDLERS[event]
    if (!handler) return {}
    try {
      heartbeat(root, event, payload.harness)
    } catch {
      // a read-only cache does not stop the hook
    }
    // One-time steps first: one may move records/ or rewrite config, so the handler reads state after them.
    const setup = await runMigrations(root, event, payload)
    const result = await handler(root, payload)
    if (setup && (event === "session-start" || event === "prompt"))
      return { ...result, context: result.context ? `${setup}\n\n${String(result.context)}` : setup }
    return result
  } catch (error) {
    logHookError(root, event, error, undefined, payload)
    return {}
  }
}

// ---- Claude Code ------------------------------------------------------------------------------------------

const CLAUDE_EVENTS: Record<string, string> = {
  "session-start": "SessionStart",
  prompt: "UserPromptSubmit",
  "pre-tool": "PreToolUse",
  "post-tool": "PostToolUse",
  "post-tool-failure": "PostToolUseFailure",
  "permission-denied": "PermissionDenied",
  stop: "Stop",
}

/** A Claude Code hook payload in the shape handle() expects. */
export function fromClaude(raw: Payload): Payload {
  const response = (raw.tool_response ?? {}) as Record<string, unknown>
  const out: Payload = {
    session_id: raw.session_id,
    cwd: raw.cwd,
    harness: "claude-code",
    prompt: raw.prompt,
    tool: raw.tool_name,
    input: raw.tool_input,
    call_id: raw.tool_use_id,
  }
  const exit = response.exitCode ?? response.exit_code
  if (typeof exit === "number") out.exit = exit
  if (response.interrupted === true || response.is_error === true) out.failed = true
  if (typeof response.stderr === "string" || typeof response.stdout === "string")
    out.output = `${response.stdout ?? ""}\n${response.stderr ?? ""}`.slice(0, 4000)
  // PostToolUseFailure carries the error instead of a response.
  if (typeof raw.error === "string") {
    out.failed = true
    out.output = raw.error.slice(0, 4000)
    const m = /exit(?:ed with)? code (\d+)/i.exec(raw.error)
    if (m && out.exit === undefined) out.exit = Number(m[1])
  }
  // A subagent's calls carry its agent_id: they count towards the main session.
  if (raw.agent_id) {
    out.child = true
    out.parent_session_id = raw.session_id
  }
  return out
}

/** handle()'s result in the shape Claude Code reads from a hook's stdout. */
export function toClaude(event: string, result: Result): Result {
  const name = CLAUDE_EVENTS[event]
  if (!name) return {}
  if (event === "pre-tool" && (result.decision === "deny" || result.decision === "ask"))
    return {
      hookSpecificOutput: {
        hookEventName: name,
        permissionDecision: result.decision,
        permissionDecisionReason: result.reason,
      },
    }
  if ((event === "session-start" || event === "prompt") && result.context)
    return { hookSpecificOutput: { hookEventName: name, additionalContext: result.context } }
  // Tell the user what the turn saved; the agent does not need it.
  if (event === "stop" && Array.isArray(result.saved) && result.saved.length)
    return {
      systemMessage: `wheelhouse saved ${result.saved.join(", ")}${result.publishing ? " (publishing the shared ones)" : ""}`,
    }
  return {}
}

// Codex shares Claude's command-hook envelope. Patch text arrives as command,
// and an unsupported "ask" response would let the call proceed unconfirmed.
export async function codex(event: string, raw: Payload, root: string): Promise<Result> {
  const payload = fromClaude(raw)
  payload.harness = "codex"
  if (raw.tool_name === "apply_patch") {
    const input = raw.tool_input as Payload | undefined
    payload.input = { patch: input?.command ?? input?.patch ?? raw.tool_input }
  }
  if (typeof raw.tool_response === "string") {
    payload.output = raw.tool_response.slice(0, 4000)
    const match = /^(?:Process exited with code|Exit code:) (\d+)/m.exec(raw.tool_response)
    if (match) payload.exit = Number(match[1])
  }
  if (event === "pre-tool") delete payload.call_id
  const result = await handle(event, payload, root)
  if (event === "pre-tool" && result.decision === "ask")
    return toClaude(event, {
      decision: "deny",
      reason: `${result.reason} Codex hooks cannot request confirmation. Run this action manually or use a harness with approval support.`,
    })
  return toClaude(event, result)
}
