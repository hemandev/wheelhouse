// Improvement signals: what went wrong or was corrected while working, so the setup can be fixed.
//
// Each signal is one JSON line:
//   v, ts, fp, source (hook | agent | probe | check | cue | session), category, target, basis, confidence,
//   evidence, detail (what the fingerprint was made from, when not the evidence), suggest, session (hashed),
//   kernel, harness, skills, verdict (guard signals only), n and last (repeats folded in at flush), extra
//
// Producers: the session hooks (guard refusals and asks, failed `wh` commands, hook errors, record problems), the
// agent (`wh signal note`) and scripts (`wh signal emit`, or `emitQuiet` from TypeScript: silent, never fails). Text is scrubbed before it is written: a line holding a credential is dropped;
// emails, links, home and temp paths, IPs and never-mention terms become placeholders. Prompts are never stored.
//
// Lines go to .cache/signals/pending.jsonl, then `flush` moves them to the sink in config (`signals.sink`):
//   records   records/signals/<YYYY-MM>/<machine>.jsonl, committed by autosave (default)
//   local     .cache/signals/local.jsonl, never committed
//
// `clusters` groups by fingerprint, recomputed when read so a kernel upgrade that changes the normaliser never
// splits a cluster. Each session counts once per cluster at its highest confidence (high 1, medium 0.5, low
// 0.25); lines without a session count once per file and day. A cluster is ready at 3+ sessions and 3+ points
// (a counted failure: 3+ sessions), or once reproduced; a cue with no target never is. Session summaries are the
// denominator, never a cluster. Fixed clusters (a line in resolved.jsonl, or `fp:<id>` cited in CHANGELOG.md,
// CHANGELOG.local.md, .agents/CHANGELOG.md or a skill's own CHANGELOG.md) and asks that were always approved are hidden; one an open
// workstream lists under `signals:` is reserved.

import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, hostname, userInfo } from "node:os"
import { dirname, join } from "node:path"
import { tryOps } from "./config.ts"
import { cacheDir } from "./paths.ts"
import { allRecords } from "./records.ts"
import * as sandbox from "./sandbox.ts"
import { looksLikeSecret } from "./scan.ts"
import { isMap, parseMap } from "./yaml.ts"

export const CATEGORIES = [
  "user-correction",
  "instruction-gap",
  "contradiction",
  "wrong-fact",
  "wrong-tool-choice",
  "guard",
  "failure",
  "record",
  "harness",
  "token-waste",
  "performance",
  "setup-friction",
  "missing-capability",
  "output-quality",
  "race",
  "other",
] as const
export const SOURCES = ["hook", "agent", "probe", "check", "cue", "session"] as const
export type Source = (typeof SOURCES)[number]
export type Category = (typeof CATEGORIES)[number]
export const BASIS = {
  "user-correction": "high",
  reproduced: "high",
  "counted-event": "medium",
  inferred: "low",
} as const
export type Basis = keyof typeof BASIS
const WEIGHT: Record<string, number> = { high: 1, medium: 0.5, low: 0.25 }
const TARGET =
  /^(?:agents-md|manual|(?:skill|rule|script|record|repo|config|kernel|tool|file|harness):[\w./ -]{1,80})$/
const EXTRA_KEY = /^[a-z][a-z0-9_]{0,23}$/
export const READY_SESSIONS = 3
export const READY_POINTS = 3
export const CONSENT_ASKS_PER_SESSION = 2

export class SignalError extends Error {
  override name = "SignalError"
}

export interface Signal {
  /** 2: the fingerprint is made from `detail ?? evidence`, so it can be recomputed when read. */
  v: 1 | 2
  ts: string
  fp: string
  source: Source
  category: Category
  target: string
  basis: Basis
  confidence: string
  evidence: string
  detail?: string
  suggest?: string
  session: string | null
  kernel: string
  harness: string
  skills: string[]
  verdict?: string
  /** How many times it happened (repeats in one session and day are folded into one line at flush). */
  n?: number
  last?: string
  extra?: Record<string, string | number>
  redacted?: boolean
  /** Set when read: the fingerprint the line was written with, when the current one differs. */
  fp_stored?: string
  /** Set when read: the file it came from (`<YYYY-MM>/<file>`, `local`, `pending`). */
  src?: string
}

export function enabled(root: string): boolean {
  if (process.env.WHEELHOUSE_SIGNALS === "0") return false
  return tryOps(root)?.get("signals.enabled", true) !== false
}

function dir(root: string): string {
  const d = join(cacheDir(root), "signals")
  mkdirSync(d, { recursive: true })
  return d
}

export function hashSession(id: unknown): string | null {
  return id ? createHash("sha256").update(String(id)).digest("hex").slice(0, 12) : null
}

/** The session a CLI call belongs to: the harness's own variable, else the last prompt's session. */
export function currentSession(root: string): string | null {
  const env = process.env.OPENCODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || process.env.CODEX_THREAD_ID
  if (env) return env
  try {
    return readFileSync(join(dir(root), "current"), "utf-8").trim() || null
  } catch {
    return null
  }
}

export function setCurrentSession(root: string, id: unknown) {
  if (id) writeFileSync(join(dir(root), "current"), String(id))
}

export function currentHarness(): string {
  if (process.env.OPENCODE || process.env.OPENCODE_SESSION_ID) return "opencode"
  if (process.env.CODEX_THREAD_ID) return "codex"
  if (process.env.CLAUDECODE) return "claude-code"
  return "unknown"
}

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g
const LINK = /\bhttps?:\/\/\S+/g
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
const WINHOME = /[A-Za-z]:\\Users\\[^\\\s]+/gi
const TMP = /(?:\/private)?\/var\/folders\/\S+|\/tmp\/\S+|\\AppData\\Local\\Temp\\\S+/gi
/** A handle such as \@someone (not an npm scope such as @types/node, not part of an address: those go first). */
const HANDLE = /(?<![\w.@/])@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\b(?!\/)/g
/** International (+44 20 7946 0958) and North American ((555) 123-4567, 555-123-4567) numbers; not dates. */
const PHONE =
  /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}\b|\(\d{3}\)\s?\d{3}-\d{4}\b|\b\d{3}[.-]\d{3}[.-]\d{4}\b/g

/**
 * Names of records that may not leave this machine (`share: false`): their folder name, and their slug when it
 * is distinctive enough to match only them (two words or more). A shared signal must not name them.
 */
export function privateNames(root: string): string[] {
  const out = new Set<string>()
  try {
    for (const r of allRecords(root)) {
      if (r.shared) continue
      out.add(r.name)
      if (r.slug.includes("-")) out.add(r.slug)
    }
  } catch {
    // no records here
  }
  return [...out].toSorted((a, b) => b.length - a.length)
}

/** null if the text holds a credential; otherwise the text with private details replaced. */
export function scrub(
  text: unknown,
  neverMention: readonly string[] = [],
  privateRecords: readonly string[] = [],
): string | null {
  if (text === null || text === undefined) return null
  let s = String(text).split(/\s+/).filter(Boolean).join(" ")
  if (looksLikeSecret(s)) return null
  const home = homedir()
  if (home && home !== "/") s = s.replaceAll(home, "~")
  s = s
    .replaceAll(WINHOME, "~")
    .replaceAll(TMP, "[temp-path]")
    .replaceAll(EMAIL, "[email]")
    .replaceAll(LINK, "[link]")
    .replaceAll(IP, "[ip]")
    .replaceAll(PHONE, "[phone]")
    .replaceAll(HANDLE, "[handle]")
  for (const name of privateRecords)
    if (name) s = s.replaceAll(new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`, "g"), "[private record]")
  for (const term of neverMention)
    if (term) s = s.replaceAll(new RegExp(`\\b${escapeRe(term)}\\b`, "gi"), "[redacted]")
  return s.slice(0, 400)
}

function escapeRe(s: string): string {
  return s.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function normalise(detail: string): string {
  return String(detail ?? "")
    .toLowerCase()
    .replaceAll(/'[^']*'|"[^"]*"|`[^`]*`/g, "'…'")
    .replaceAll(/(?:~|\.{1,2})?(?:\/[\w.@-]+)+\/?/g, "<path>")
    .replaceAll(/\d+/g, "#")
    .replaceAll(/[^\w#<>'…]+/g, " ")
    .trim()
    .split(/\s+/)
    .join(" ")
}

export function fingerprint(category: string, target: string, detail = ""): string {
  return createHash("sha256")
    .update(`${category}|${target}|${normalise(detail)}`)
    .digest("hex")
    .slice(0, 16)
}

export interface EmitOptions {
  source: Source
  category: string
  target: string
  basis: string
  evidence: string
  suggest?: string | null
  session?: unknown
  harness?: string | null
  skills?: string[]
  verdict?: string
  detail?: string
  /** Short facts (counts, durations, a model name): keys lowercase, values numbers or short text. */
  extra?: Record<string, unknown>
}

/** Append one signal to pending. Returns it, or null when disabled or dropped by the scrub. */
export function emit(root: string, o: EmitOptions): Signal | null {
  if (!SOURCES.includes(o.source)) throw new SignalError(`source must be one of: ${SOURCES.join(", ")}`)
  if (!CATEGORIES.includes(o.category as Category))
    throw new SignalError(`category must be one of: ${CATEGORIES.join(", ")}`)
  if (!(o.basis in BASIS)) throw new SignalError(`basis must be one of: ${Object.keys(BASIS).join(", ")}`)
  if (!TARGET.test(o.target ?? ""))
    throw new SignalError(
      "target: agents-md, manual, or skill:|rule:|script:|record:|repo:|config:|kernel:|tool:|file:|harness: followed by a name",
    )
  if (!enabled(root)) return null
  const cfg = tryOps(root)
  const never = cfg?.list("privacy.never_mention") ?? []
  const hidden = privateNames(root)
  const evidence = scrub(o.evidence, never, hidden)
  const suggest = o.suggest ? scrub(o.suggest, never, hidden) : null
  const detail = o.detail === undefined ? undefined : scrub(o.detail, never, hidden)
  if (!evidence || (o.suggest && suggest === null) || detail === null) return null
  const rec: Signal = {
    v: 2,
    ts: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    fp: fingerprint(o.category, o.target, detail ?? evidence),
    source: o.source,
    category: o.category as Category,
    target: o.target,
    basis: o.basis as Basis,
    confidence: BASIS[o.basis as Basis],
    evidence,
    session: hashSession(o.session),
    kernel: cfg?.version ?? "",
    harness: o.harness || "unknown",
    skills: [...new Set(o.skills)].toSorted().slice(0, 10),
  }
  if (detail !== undefined && detail !== evidence) rec.detail = detail
  if (suggest) rec.suggest = suggest
  if (o.verdict) rec.verdict = o.verdict
  const extra = cleanExtra(o.extra, never, hidden)
  if (extra) rec.extra = extra
  appendFileSync(join(dir(root), "pending.jsonl"), `${JSON.stringify(rec)}\n`)
  return rec
}

function cleanExtra(
  raw: unknown,
  never: readonly string[],
  hidden: readonly string[],
): Record<string, string | number> | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const out: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(raw).slice(0, 12)) {
    if (!EXTRA_KEY.test(k)) continue
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v
    else if (typeof v === "string") {
      const s = scrub(v, never, hidden)
      if (s) out[k] = s.slice(0, 80)
    }
  }
  return Object.keys(out).length ? out : undefined
}

/** `emit` for scripts and probes: never throws, never prints. */
export function emitQuiet(root: string, o: EmitOptions): Signal | null {
  try {
    return emit(root, o)
  } catch {
    return null
  }
}

/**
 * Fold repeats: lines with the same fingerprint, session, source, verdict and day become one line with `n` (how
 * many) and `last` (the latest time). Keeps the files small; readers count `n`.
 */
export function fold(lines: readonly string[]): string[] {
  const out: Record<string, unknown>[] = []
  const byKey = new Map<string, Record<string, unknown>>()
  for (const line of lines) {
    let s: Record<string, unknown>
    try {
      s = JSON.parse(line)
    } catch {
      continue
    }
    if (s && typeof s === "object" && s.source === "session" && s.session) {
      // A session line is rewritten each turn: keep the latest.
      const key = `session|${s.session}`
      const seen = byKey.get(key)
      if (seen) Object.assign(seen, s)
      else {
        byKey.set(key, s)
        out.push(s)
      }
      continue
    }
    if (!s || typeof s !== "object" || typeof s.fp !== "string" || s.redacted) {
      if (s && typeof s === "object") out.push(s)
      continue
    }
    const key = [s.fp, s.session, s.source, s.verdict, String(s.ts).slice(0, 10)].join("|")
    const seen = byKey.get(key)
    if (!seen) {
      byKey.set(key, s)
      out.push(s)
      continue
    }
    seen.n = (Number(seen.n) || 1) + (Number(s.n) || 1)
    const ts = String(s.last ?? s.ts)
    if (ts >= String(seen.last ?? seen.ts)) {
      // The latest wording wins (same fingerprint, so the same problem).
      seen.last = ts
      for (const k of ["evidence", "suggest", "extra"] as const) if (s[k] !== undefined) seen[k] = s[k]
    }
  }
  return out.map((s) => JSON.stringify(s))
}

function machine(): string {
  let user = ""
  try {
    user = userInfo().username
  } catch {
    // no user name on some containers
  }
  return `m-${createHash("sha256").update(`${hostname()}|${user}`).digest("hex").slice(0, 8)}`
}

/** Where flushed signals go; always local in a sandbox, whose host publishes record folders and nothing else. */
function sink(root: string): "records" | "local" {
  if (sandbox.on()) return "local"
  return tryOps(root)?.get("signals.sink", "records") === "local" ? "local" : "records"
}

/** Move pending lines to the sink, at most every signals.flush_every_hours unless forced. Returns lines moved. */
export function flush(root: string, opts: { force?: boolean; now?: Date } = {}): number {
  const d = dir(root)
  const pending = join(d, "pending.jsonl")
  if (!existsSync(pending)) return 0
  const lines = readFileSync(pending, "utf-8")
    .split("\n")
    .filter((l) => l.trim())
  if (!lines.length) return 0
  const now = opts.now ?? new Date()
  const stamp = join(d, "last_flush")
  if (!opts.force) {
    const hours = tryOps(root)?.num("signals.flush_every_hours", 6) ?? 6
    if (!existsSync(stamp)) {
      // Session lines alone do not start a publish: they wait for the first interval.
      if (lines.every((l) => l.includes('"source":"session"'))) {
        writeFileSync(stamp, now.toISOString())
        return 0
      }
    } else {
      const last = new Date(readFileSync(stamp, "utf-8").trim())
      if (now.getTime() - last.getTime() < hours * 3_600_000) return 0
    }
  }
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  const target =
    sink(root) === "records"
      ? join(root, "records", "signals", month, `${machine()}.jsonl`)
      : join(d, "local.jsonl")
  mkdirSync(dirname(target), { recursive: true })
  appendFileSync(target, `${fold(lines).join("\n")}\n`)
  unlinkSync(pending)
  writeFileSync(stamp, now.toISOString())
  return lines.length
}

function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return []
  const out: Record<string, unknown>[] = []
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line)
      if (v && typeof v === "object") out.push(v)
    } catch {
      // a broken line is skipped
    }
  }
  return out
}

/**
 * Tombstone your own lines of a cluster: every line of it in pending, the local sink and this machine's files under
 * records/signals/ is replaced by `{v, ts, fp, redacted: true}` (published files too, at the next autosave and
 * push). Readers skip tombstones. Other machines' lines are theirs to redact. Returns how many lines.
 */
export function redact(root: string, fp: string): number {
  if (!/^[0-9a-f]{16}$/.test(fp ?? ""))
    throw new SignalError("fingerprint: 16 hex characters, as `wh signal top` shows")
  const mine = `${machine()}.jsonl`
  let count = 0
  for (const [label, file] of signalFiles(root)) {
    if (!existsSync(file) || (label.includes("/") && !label.endsWith(`/${mine}`))) continue
    const before = readFileSync(file, "utf-8").split("\n")
    const after = before.map((line) => tombstone(line, fp))
    const n = after.filter((l, i) => l !== before[i]).length
    if (n) writeFileSync(file, after.join("\n"))
    count += n
  }
  return count
}

/** The line as a tombstone when it belongs to cluster `fp` (by the fingerprint written or the current one). */
function tombstone(line: string, fp: string): string {
  if (!line.trim()) return line
  let s: Record<string, unknown>
  try {
    s = JSON.parse(line)
  } catch {
    return line
  }
  if (!s || typeof s.fp !== "string" || s.redacted) return line
  const now =
    s.v === 2 ? fingerprint(String(s.category), String(s.target), String(s.detail ?? s.evidence ?? "")) : s.fp
  if (s.fp !== fp && now !== fp) return line
  return JSON.stringify({ v: s.v ?? 1, ts: s.ts, fp: s.fp, redacted: true })
}

/** Every signal file: [label, path]. */
function signalFiles(root: string): [string, string][] {
  const files: [string, string][] = []
  const base = join(root, "records", "signals")
  if (existsSync(base))
    for (const month of readdirSync(base)) {
      const md = join(base, month)
      if (!/^\d{4}-\d{2}$/.test(month)) continue
      for (const f of readdirSync(md)) if (f.endsWith(".jsonl")) files.push([`${month}/${f}`, join(md, f)])
    }
  files.push(["local", join(dir(root), "local.jsonl")], ["pending", join(dir(root), "pending.jsonl")])
  return files
}

/**
 * A session summary, the denominator rather than a problem: the hooks' own line (`source: session`, target
 * `kernel:session`), and the legacy format's (`layer: session`, category or target `session`).
 */
function isSessionLine(raw: Record<string, unknown>): boolean {
  return (
    raw.source === "session" ||
    raw.target === "kernel:session" ||
    raw.layer === "session" ||
    raw.category === "session" ||
    raw.target === "session"
  )
}

/**
 * Lines in the legacy (v1) format, written before wheelhouse by an ops repo's own scripts, name the source
 * `layer` and a session's figures `counts`: read them in today's shape.
 */
function legacy(raw: Record<string, unknown>, s: Signal) {
  if (isSessionLine(raw)) s.source = "session"
  else if (typeof raw.source !== "string" && typeof raw.layer === "string")
    s.source = SOURCES.includes(raw.layer as Source) ? (raw.layer as Source) : "agent"
  if (s.source === "session" && !s.extra && raw.counts && typeof raw.counts === "object") {
    const c = raw.counts as Record<string, unknown>
    s.extra = { turns: Number(c.turns) || 0, calls: Number(c.calls) || 0, failures: Number(c.failures) || 0 }
  }
  if (!Array.isArray(s.skills)) s.skills = []
}

/**
 * Every signal, tombstones left out. A line written with v 2 gets its fingerprint recomputed with the current
 * normaliser (the old one kept in `fp_stored`), so a change to it never splits a cluster.
 */
export function loadAll(root: string, opts: { sessions?: boolean } = {}): Signal[] {
  const out: Signal[] = []
  for (const [label, file] of signalFiles(root))
    for (const raw of readJsonl(file)) {
      if (typeof raw.fp !== "string" || raw.redacted) continue
      const s = raw as unknown as Signal
      legacy(raw, s)
      if (s.source === "session" && !opts.sessions) continue
      s.src = label
      // Lines written by another tool before wheelhouse (an ops repo's own signals history) may name the text
      // `detail` and the advice `suggestion`; read them as evidence and suggest rather than as nothing.
      if (typeof s.evidence !== "string")
        s.evidence =
          typeof raw.detail === "string" ? raw.detail : typeof raw.what === "string" ? raw.what : ""
      if (s.suggest == null && typeof raw.suggestion === "string") s.suggest = raw.suggestion
      if (s.v === 2) {
        const now = fingerprint(s.category, s.target, s.detail ?? s.evidence)
        if (now !== s.fp) {
          s.fp_stored = s.fp
          s.fp = now
        }
      }
      out.push(s)
    }
  return out
}

function resolvedFile(root: string): string {
  return sink(root) === "records"
    ? join(root, "records", "signals", "resolved.jsonl")
    : join(dir(root), "resolved.jsonl")
}

/** The changelogs that may cite a fix: the kernel's, this ops repo's own (and its guidance log), and each skill's. */
function changelogs(root: string): [string, string][] {
  const out: [string, string][] = [
    ["CHANGELOG.md", "fixed upstream (CHANGELOG.md)"],
    ["CHANGELOG.local.md", "fixed here (CHANGELOG.local.md)"],
    [".agents/CHANGELOG.md", "fixed here (.agents/CHANGELOG.md)"],
  ]
  const skills = join(root, ".agents", "skills")
  if (existsSync(skills))
    for (const name of readdirSync(skills).toSorted())
      out.push([`.agents/skills/${name}/CHANGELOG.md`, `fixed in skill ${name} (its CHANGELOG.md)`])
  return out
}

/** {fp: how} from resolved.jsonl and `fp:<id>` citations in the changelogs. */
export function resolved(root: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of readJsonl(resolvedFile(root)))
    if (typeof r.fp === "string")
      out.set(r.fp, r.wontfix ? `won't fix: ${r.wontfix}` : `fixed by ${r.by ?? "?"}`)
  for (const [rel, how] of changelogs(root)) {
    const f = join(root, rel)
    if (!existsSync(f)) continue
    for (const m of readFileSync(f, "utf-8").matchAll(/\bfp:([0-9a-f]{16})\b/g))
      if (!out.has(m[1] ?? "")) out.set(m[1] ?? "", how)
  }
  return out
}

/** {fp: workstream} for fingerprints an open or paused workstream lists under `signals:` (someone is on it). */
export function reserved(root: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of allRecords(root)) {
    if (r.kind !== "workstream" || (r.status !== "open" && r.status !== "paused")) continue
    const list = Array.isArray(r.meta.signals) ? r.meta.signals : String(r.meta.signals ?? "").split(/[\s,]+/)
    for (const fp of list.map(String)) if (/^[0-9a-f]{16}$/.test(fp)) out.set(fp, r.key)
  }
  return out
}

export function resolve(root: string, fp: string, opts: { by?: string; wontfix?: string; note?: string }) {
  if (!/^[0-9a-f]{16}$/.test(fp ?? ""))
    throw new SignalError("fingerprint: 16 hex characters, as `wh signal top` shows")
  if (!opts.by && !opts.wontfix)
    throw new SignalError("give --by <commit, PR or record> or --wontfix <reason>")
  const rec: Record<string, string> = { fp, ts: new Date().toISOString() }
  if (opts.by) rec.by = scrub(opts.by) ?? "[redacted]"
  if (opts.wontfix) rec.wontfix = scrub(opts.wontfix) ?? "[redacted]"
  if (opts.note) rec.note = scrub(opts.note) ?? "[redacted]"
  const f = resolvedFile(root)
  mkdirSync(dirname(f), { recursive: true })
  appendFileSync(f, `${JSON.stringify(rec)}\n`)
  return rec
}

/** Where a fix for this target belongs: local | upstream | vendored | repo:<name> | unknown. */
export function route(root: string, target: string): string {
  const [kind, ...rest] = (target ?? "").split(":")
  const name = rest.join(":")
  let lock: Record<string, { kind?: string }> = {}
  try {
    lock = JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files ?? {}
  } catch {
    // not an ops repo
  }
  if (kind === "skill") {
    const d = join(root, ".agents", "skills", name)
    if (existsSync(join(d, "SOURCE.md"))) return "vendored"
    if (lock[`.agents/skills/${name}/SKILL.md`]?.kind === "managed") return "upstream"
    return existsSync(d) ? "local" : "unknown"
  }
  if (kind === "rule") {
    try {
      const kernel = parseMap(readFileSync(join(root, "policy", "kernel.yaml"), "utf-8"))
      if (Array.isArray(kernel.rules) && kernel.rules.some((r) => isMap(r) && String(r.id) === name))
        return "upstream"
    } catch {
      // no kernel rules here
    }
    return "local"
  }
  if (kind === "script" || kind === "file") {
    // `wh <command>` and `hook <event>` are the kernel's; a path is routed by who owns the file.
    const path = name.split(" ")[0] ?? ""
    if (kind === "script" && !/[/.]/.test(path)) return "upstream"
    const skill = /^\.agents\/skills\/([^/]+)\//.exec(path)
    if (skill) return route(root, `skill:${skill[1]}`)
    if (lock[path]?.kind === "managed") return "upstream"
    if (existsSync(join(root, path))) return "local"
    return path.startsWith("src/") ? "upstream" : "unknown"
  }
  if (kind === "kernel" || kind === "record") return "upstream"
  if (kind === "harness") return "local"
  if (kind === "repo") return `repo:${name.split("/")[0]}`
  if (kind === "config" || target === "manual") return "local"
  if (target === "agents-md") return "upstream or local block"
  return "unknown"
}

export type ClusterStatus = "ready" | "reserved" | "watching" | "consent" | "fixed"

export interface Cluster {
  fp: string
  status: ClusterStatus
  category: string
  target: string
  route: string
  sessions: number
  points: number
  n: number
  first: string
  last: string
  evidence: string
  suggest: string | null
  resolution: string | null
  /** The workstream working on it, when reserved. */
  reservedBy: string | null
}

const ORDER: Record<ClusterStatus, number> = { ready: 0, reserved: 1, watching: 2, consent: 3, fixed: 4 }
/** What a person said or checked comes first within a status. */
const FIRST = new Set(["user-correction", "wrong-fact"])

export interface ClusterFilter {
  /** Only lines on or after this day (YYYY-MM-DD). */
  since?: string
  category?: string
  /** A target, or a prefix of one (`skill:`, `script:wh`). */
  target?: string
}

export function clusters(root: string, includeHidden = false, filter: ClusterFilter = {}): Cluster[] {
  const byFp = new Map<string, Signal[]>()
  for (const s of loadAll(root)) {
    if (filter.since && (s.last ?? s.ts).slice(0, 10) < filter.since) continue
    if (filter.category && s.category !== filter.category) continue
    if (filter.target && !s.target.startsWith(filter.target)) continue
    byFp.set(s.fp, [...(byFp.get(s.fp) ?? []), s])
  }
  const fixedRaw = resolved(root)
  const taken = reserved(root)
  const out: Cluster[] = []
  for (const [fp, unsorted] of byFp) {
    const items = unsorted.toSorted((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    // A fix or reservation may cite the fingerprint the lines were written with.
    const ids = [fp, ...new Set(items.map((s) => s.fp_stored).filter(Boolean) as string[])]
    const fixedHow = ids.map((id) => fixedRaw.get(id)).find(Boolean) ?? null
    const takenBy = ids.map((id) => taken.get(id)).find(Boolean) ?? null
    const perSession = new Map<string, number>()
    for (const s of items) {
      // Lines without a session (probes, scripts) count once per file and day, not once each.
      const key = s.session ?? `${s.src ?? "?"}:${s.ts.slice(0, 10)}`
      perSession.set(key, Math.max(perSession.get(key) ?? 0, WEIGHT[s.confidence] ?? 0.25))
    }
    const sessions = perSession.size
    const points = [...perSession.values()].reduce((a, b) => a + b, 0)
    const reproduced = items.some((s) => s.basis === "reproduced")
    const count = (v: string) =>
      items.filter((s) => s.verdict === v).reduce((a, s) => a + (Number(s.n) || 1), 0)
    const asks = count("ask")
    // Asked again and again in one session is friction, not consent, even when the user said yes each time.
    const asksBySession = new Map<string, number>()
    for (const s of items)
      if (s.verdict === "ask" && s.session)
        asksBySession.set(s.session, (asksBySession.get(s.session) ?? 0) + (Number(s.n) || 1))
    const consent =
      items[0]?.category === "guard" &&
      asks > 0 &&
      !count("deny") &&
      !count("declined") &&
      count("approved") >= asks &&
      Math.max(0, ...asksBySession.values()) <= CONSENT_ASKS_PER_SESSION
    // A failure the hooks counted (a hook error, a failed `wh` command or step) is breakage seen, not inferred:
    // ready at 3 sessions whatever its weight. A cue with no target names nothing to fix: watching at most.
    const failure = items.every((s) => s.category === "failure" && s.basis === "counted-event")
    const vague = items.every((s) => s.source === "cue") && items.at(-1)?.target === "unknown"
    let status: ClusterStatus
    if (fixedHow) status = "fixed"
    else if (consent) status = "consent"
    else if (takenBy) status = "reserved"
    else if (vague) status = "watching"
    else if (reproduced || (sessions >= READY_SESSIONS && (points >= READY_POINTS || failure)))
      status = "ready"
    else status = "watching"
    if ((status === "fixed" || status === "consent") && !includeHidden) continue
    const latest = items.at(-1) as Signal
    const suggests = items.map((s) => s.suggest).filter(Boolean) as string[]
    out.push({
      fp,
      status,
      category: latest.category,
      target: latest.target,
      route: route(root, latest.target),
      sessions,
      points: Math.round(points * 100) / 100,
      n: items.reduce((sum, s) => sum + (Number(s.n) || 1), 0),
      first: (items[0]?.ts ?? "").slice(0, 10),
      last: items
        .map((s) => s.last ?? s.ts)
        .toSorted()
        .at(-1)
        ?.slice(0, 10) as string,
      evidence: latest.evidence,
      suggest: suggests.at(-1) ?? null,
      resolution: fixedHow,
      reservedBy: takenBy,
    })
  }
  const first = (c: Cluster) => (FIRST.has(c.category) ? 0 : 1)
  return out.toSorted(
    (a, b) =>
      ORDER[a.status] - ORDER[b.status] ||
      first(a) - first(b) ||
      b.points - a.points ||
      b.sessions - a.sessions ||
      (a.last < b.last ? -1 : 1),
  )
}

/** Every line of the cluster `fp` names: its current fingerprint, or one its lines were written with. */
export interface SessionsSummary {
  sessions: number
  harness: Record<string, number>
  turns: number
  calls: number
  failures: number
  /** Skills used, most sessions first. */
  skills: [string, number][]
}

/** What the session lines say about the sessions behind the signals: the denominator for `top`. */
export function sessionsSummary(root: string, since?: string): SessionsSummary {
  const last = new Map<string, Signal>()
  for (const s of loadAll(root, { sessions: true })) {
    if (s.source !== "session" || !s.session) continue
    if (since && s.ts.slice(0, 10) < since) continue
    const seen = last.get(s.session)
    if (!seen || s.ts >= seen.ts) last.set(s.session, s)
  }
  const out: SessionsSummary = {
    sessions: last.size,
    harness: {},
    turns: 0,
    calls: 0,
    failures: 0,
    skills: [],
  }
  const skills = new Map<string, number>()
  for (const s of last.values()) {
    out.harness[s.harness] = (out.harness[s.harness] ?? 0) + 1
    out.turns += Number(s.extra?.turns) || 0
    out.calls += Number(s.extra?.calls) || 0
    out.failures += Number(s.extra?.failures) || 0
    for (const k of s.skills ?? []) skills.set(k, (skills.get(k) ?? 0) + 1)
  }
  out.skills = [...skills].toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 8)
  return out
}

export function show(root: string, fp: string): Signal[] {
  const all = loadAll(root)
  const now = new Set(all.filter((s) => s.fp === fp || s.fp_stored === fp).map((s) => s.fp))
  const items = all.filter((s) => now.has(s.fp))
  if (!items.length) throw new SignalError(`no signals with fingerprint ${fp}`)
  return items.toSorted((a, b) => (a.ts < b.ts ? -1 : 1))
}

export function readyCount(root: string): number {
  try {
    return clusters(root).filter((c) => c.status === "ready").length
  } catch {
    return 0
  }
}
