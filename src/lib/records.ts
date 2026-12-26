// Records: investigations (a question), workstreams (a change), reports (a document) and recipes (a repeated
// job with a memory), written as the work happens.
//
// records/investigations/<YYYY-MM-DD>-<slug>/investigation.md   Context, Where it stands, Conclusion
// records/workstreams/<YYYY-MM-DD>-<slug>/plan.md                Goal, Plan, Changes, Repos and branches
// records/reports/<YYYY-MM-DD>-<slug>/report.mdx                 the document (built by `wh report build`)
// records/recipes/<YYYY-MM-DD>-<slug>/recipe.md                  a scheduled job (recipes.ts runs it)
//   sessions/NN-<author>-<angle>.md   one file per session, written only by that session, ending in a Hand-off
//   evidence/                          what someone needs to check or continue the work
//
// A main file's `share:` says whether the record may leave this machine (sharing.ts). Conclusions and status
// changes are the user's call; the agent never sets done or paused on its own.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { tryOps } from "./config.ts"
import type { Ops } from "./config.ts"
import { userName } from "./git.ts"
import { section } from "./manual.ts"
import { cacheDir, relPosix } from "./paths.ts"
import * as sandbox from "./sandbox.ts"
import { asList, setFrontMatterKey, splitFrontMatter, stringify } from "./yaml.ts"
import type { YamlMap } from "./yaml.ts"

export const KINDS = {
  investigation: { folder: "investigations", main: "investigation.md" },
  workstream: { folder: "workstreams", main: "plan.md" },
  report: { folder: "reports", main: "report.mdx" },
  recipe: { folder: "recipes", main: "recipe.md" },
} as const
export type RecordKind = keyof typeof KINDS
export const STATUSES = ["open", "paused", "done", "archived"] as const
export type Status = (typeof STATUSES)[number]
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/

export class RecordError extends Error {
  override name = "RecordError"
}

export class Rec {
  constructor(
    readonly kind: RecordKind,
    readonly dir: string,
    readonly meta: YamlMap,
  ) {}

  get main(): string {
    return join(this.dir, KINDS[this.kind].main)
  }
  get name(): string {
    return this.dir.split(/[\\/]/).pop() ?? ""
  }
  get slug(): string {
    return this.name.slice(11)
  }
  get status(): Status {
    return (this.meta.status as Status) ?? "open"
  }
  get title(): string {
    return String(this.meta.title ?? this.name)
  }
  /** May leave this machine. A main file without `share:` (older records) counts as shared. */
  get shared(): boolean {
    return this.meta.share !== false
  }
  /** The record's folder under records/, e.g. investigations/2026-11-14-disk-full. */
  get key(): string {
    return `${KINDS[this.kind].folder}/${this.name}`
  }

  sessions(): string[] {
    const d = join(this.dir, "sessions")
    if (!existsSync(d)) return []
    return readdirSync(d)
      .filter((f) => SESSION_FILE.test(f))
      .toSorted()
      .map((f) => join(d, f))
  }

  /** The tracker key (`ticket:`, or `jira:` as older records write it), or "". */
  get ticket(): string {
    return String(this.meta.ticket ?? this.meta.jira ?? "").trim()
  }
  /** Records this one builds on or belongs with (`links:`, or a workstream's `investigations:`), as written. */
  get links(): string[] {
    return [...asList(this.meta.links), ...asList(this.meta.investigations)].map((l) => l.replace(/\/+$/, ""))
  }
  /** Whether `other` is one of this record's links (by folder name, slug or path). */
  linksTo(other: Rec): boolean {
    return this.links.some((l) => {
      const last = l.split("/").pop() ?? l
      return last === other.name || last === other.slug
    })
  }
  /** Whoever wrote the latest session (else the creator): the record's owner for automatic changes. */
  owner(): string {
    const sessions = this.sessions()
    for (const s of [...sessions].toReversed()) {
      const who = sessionAuthor(s)
      if (who) return who
    }
    return this.meta.author
      ? handleOf(String(this.meta.author))
      : (asList(this.meta.authors).map(handleOf)[0] ?? "")
  }

  /** Everyone who wrote a session (or created the record, or is listed in `authors:`), as handles. */
  authors(): string[] {
    const out = new Set<string>()
    if (this.meta.author) out.add(handleOf(String(this.meta.author)))
    for (const a of asList(this.meta.authors)) out.add(handleOf(a))
    for (const s of this.sessions()) {
      const who = sessionAuthor(s)
      if (who) out.add(who)
    }
    return [...out]
  }

  /** The newest date among the main file and its sessions (YYYY-MM-DD). */
  lastActivity(): string {
    const dates = [String(this.meta.date ?? "")]
    for (const s of this.sessions()) {
      try {
        dates.push(String(splitFrontMatter(readFileSync(s, "utf-8")).meta.date ?? ""))
      } catch {
        // a broken session file does not hide the record
      }
    }
    return dates.toSorted().at(-1) ?? ""
  }

  daysIdle(today: Date = new Date()): number {
    const last = this.lastActivity()
    if (!last) return 0
    const ms = new Date(`${localDate(today)}T00:00:00`).getTime() - new Date(`${last}T00:00:00`).getTime()
    return Math.max(0, Math.round(ms / 86_400_000))
  }

  /** The first line of the latest session's Hand-off, or the main file's Where it stands. */
  nextStep(): string {
    for (const s of [...this.sessions()].toReversed()) {
      const line = firstLine(section(readFileSync(s, "utf-8"), "Hand-off"))
      if (line) return line
    }
    try {
      return firstLine(section(readFileSync(this.main, "utf-8"), "Where it stands"))
    } catch {
      return ""
    }
  }

  rel(root: string): string {
    return relPosix(this.dir, root)
  }
}

function firstLine(text: string): string {
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s*/, "")
    if (line && !line.startsWith("<!--") && !line.startsWith("(") && !/^[A-Z][\w ]*:\s*$/.test(line))
      return line.slice(0, 200)
  }
  return ""
}

const SESSION_FILE = /^\d\d-.*\.md$/

/** A name as a handle: lowercase letters, digits and dashes. */
export function handleOf(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replaceAll(/[\u0300-\u036F]/g, "")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "")
      .slice(0, 30)
      .replace(/-+$/, "") || "someone"
  )
}

/**
 * Your git user name, remembered in `.cache/me` while git gives one, and recalled from there when it does not (a
 * sandboxed shell that cannot read ~/.gitconfig), so a record is not written by "unknown".
 */
function knownName(root: string, name: string): string {
  const file = join(cacheDir(root), "me")
  let known = ""
  try {
    known = readFileSync(file, "utf-8").trim()
  } catch {
    // nothing remembered yet
  }
  if (!name || name === "unknown") return known || "unknown"
  if (name !== known)
    try {
      writeFileSync(file, name)
    } catch {
      // remembering is best effort
    }
  return name
}

/**
 * Who you are in records: WHEELHOUSE_AUTHOR (a sandbox's host sets it), else `me.handle` in config
 * (config.local.yaml), else your git user name as a handle (the last one seen here when git cannot say).
 */
export async function me(root: string, cfg: Ops | null = tryOps(root)): Promise<string> {
  const set = sandbox.author() ?? cfg?.get("me.handle")
  if (typeof set === "string" && set.trim()) return handleOf(set)
  return handleOf(knownName(root, await userName(root)))
}

/** The same, without spawning git asynchronously (the guard rails are synchronous). */
export function meSync(root: string, cfg: Ops | null = tryOps(root)): string {
  const set = sandbox.author() ?? cfg?.get("me.handle")
  if (typeof set === "string" && set.trim()) return handleOf(set)
  try {
    const r = Bun.spawnSync(["git", "config", "user.name"], {
      cwd: root,
      env: { ...process.env },
      stdout: "pipe",
      stderr: "ignore",
    })
    return handleOf(knownName(root, r.stdout.toString().trim()))
  } catch {
    return handleOf(knownName(root, ""))
  }
}

/** A session file's author: its front matter, else the handle in an `NN-<author>-<angle>.md` name. */
export function sessionAuthor(file: string): string {
  try {
    const author = splitFrontMatter(readFileSync(file, "utf-8")).meta.author
    if (author) return handleOf(String(author))
  } catch {
    // fall back to the name
  }
  return ""
}

export const DEFAULT_BRANCH = "records"

/** The records branch: `records.branch` in config.yaml, else `records`. It is always mounted at records/. */
export function branchName(cfg: Ops | null): string {
  const v = cfg?.get("records.branch")
  return typeof v === "string" && /^[\w./-]+$/.test(v.trim()) ? v.trim() : DEFAULT_BRANCH
}

/**
 * Whether new records start shared: always in a sandbox (it is deleted when idle, so a private record would be
 * lost); else `records.share_new`, else shared in solo mode and private in a team.
 */
export function shareNew(cfg: Ops | null): boolean {
  if (sandbox.on()) return true
  const v = cfg?.get("records.share_new")
  if (typeof v === "boolean") return v
  return cfg?.mode !== "team"
}

const pad2 = (n: number) => String(n).padStart(2, "0")

export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function recordsDir(root: string): string {
  return join(root, "records")
}

export function allRecords(root: string): Rec[] {
  const out: Rec[] = []
  for (const kind of Object.keys(KINDS) as RecordKind[]) {
    const d = join(recordsDir(root), KINDS[kind].folder)
    if (!existsSync(d)) continue
    for (const sub of readdirSync(d).toSorted()) {
      const dir = join(d, sub)
      const f = join(dir, KINDS[kind].main)
      if (!existsSync(f)) continue
      let meta: YamlMap
      try {
        meta = splitFrontMatter(readFileSync(f, "utf-8")).meta
      } catch {
        meta = { title: sub, status: "open", broken: true }
      }
      out.push(new Rec(kind, dir, meta))
    }
  }
  return out
}

/** A record by directory, folder name, slug, or path relative to the root. */
export function find(root: string, ref: string): Rec {
  const abs = resolve(root, ref)
  const bySlug: Rec[] = []
  for (const r of allRecords(root)) {
    if (resolve(r.dir) === abs) return r
    if (ref === r.name || ref === r.rel(root)) return r
    if (ref === r.slug) bySlug.push(r)
  }
  // A slug a series repeats (a daily digest's folders all end in -digest) means its newest record.
  const newest = bySlug.toSorted((a, b) => (a.name < b.name ? 1 : -1))[0]
  if (newest) return newest
  throw new RecordError(`no record matches ${JSON.stringify(ref)}`)
}

function angleSlug(angle: string): string {
  const s = angle
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
  return (s || "session").slice(0, 40).replace(/-+$/, "")
}

const MAIN_TEMPLATES: Record<Exclude<RecordKind, "report">, (title: string, summary: string) => string> = {
  recipe: (title, summary) => `# ${title}

## What it does

${summary}

## Prompt

What every run is told. Keep it short: a run also sees the recipe's state.yaml (what previous runs found and
already reported) and the brief.

## Follow-ups
`,
  investigation: (title, summary) => `# ${title}

## Context

${summary}

## Where it stands

Just opened.

## Conclusion

Written when the user says to consolidate: the cause, the evidence, what fixes it, what is still open.

## Follow-ups
`,
  workstream: (title, summary) => `# ${title}

## Goal

- **Ask:** ${summary}
- **Why:** 
- **Done means:** 

## Plan

- [ ] 

## Changes

Every change to the Goal or the Plan other than a tick: \`YYYY-MM-DD · session NN · what changed · why\`.

## Repos and branches

| Repo | Worktree or folder | Branch | PR | Status |
| --- | --- | --- | --- | --- |

## Outcome

Written when the user says it is done or parked: what shipped, what did not and why, against baseline.md.

## Follow-ups
`,
}

const SESSION_TEMPLATES: Record<RecordKind, (nn: string, angle: string) => string> = {
  investigation: (nn, angle) => `# Session ${nn}: ${angle}

## Asked

## Checked and found

## Hand-off

Next:

Only on this machine:
`,
  workstream: (nn, angle) => `# Session ${nn}: ${angle}

## Asked

## Done

## Checked

## Pushed / PR

## Hand-off

Next:

Only on this machine:
`,
  report: (nn, angle) => `# Session ${nn}: ${angle}

## Asked

## Checked and found

## Hand-off

Next:

Only on this machine:
`,
  recipe: (nn, angle) => `# Session ${nn}: ${angle}

## What changed

## Hand-off

Next:

Only on this machine:
`,
}

function frontMatter(meta: YamlMap): string {
  return `---\n${stringify(meta)}---\n\n`
}

export async function create(
  root: string,
  kind: RecordKind,
  slug: string,
  title: string,
  opts: {
    summary?: string
    angle?: string
    author?: string
    share?: boolean
    ticket?: string
    links?: string[]
  } = {},
): Promise<{ dir: string; session: string }> {
  if (kind === "report") throw new RecordError("reports are created with `wh report new`")
  if (!(kind in KINDS)) throw new RecordError(`kind must be one of ${Object.keys(KINDS).join(", ")}`)
  if (!SLUG.test(slug))
    throw new RecordError(
      "slug: 3-64 characters, lowercase letters, digits and dashes; describe the symptom or goal",
    )
  const existing = allRecords(root).find((r) => r.slug === slug)
  if (existing) throw new RecordError(`a record with slug ${slug} exists: ${existing.rel(root)}`)
  const dir = join(recordsDir(root), KINDS[kind].folder, `${localDate()}-${slug}`)
  const cfg = tryOps(root)
  const author = opts.author ?? (await me(root, cfg))
  const summary = opts.summary ?? ""
  const meta: YamlMap = {
    title,
    status: "open",
    date: localDate(),
    author,
    summary: summary || title,
    // A private record in a sandbox would be deleted with it, so --private does not apply there.
    share: sandbox.on() || (opts.share ?? shareNew(cfg)),
    ...sandbox.recordMeta(),
  }
  if (opts.ticket) meta.ticket = opts.ticket
  if (opts.links?.length) {
    const all = allRecords(root)
    meta.links = opts.links.map((l) => {
      const hit = all.find((x) => x.slug === l || x.name === l || x.rel(root) === l)
      if (!hit) throw new RecordError(`no record matches ${JSON.stringify(l)} (--link)`)
      return hit.key
    })
  }
  mkdirSync(join(dir, "sessions"), { recursive: true })
  mkdirSync(join(dir, "evidence"), { recursive: true })
  writeFileSync(join(dir, "evidence", ".gitkeep"), "")
  writeFileSync(
    join(dir, KINDS[kind].main),
    frontMatter(meta) + MAIN_TEMPLATES[kind](title, summary || "What prompted this, in a few lines."),
  )
  const session = await addSession(root, new Rec(kind, dir, meta), opts.angle ?? "start", author)
  return { dir, session }
}

/** The next session number: one more than the highest so far (numbers stay unique when files are removed). */
export function nextSessionNumber(record: Rec): number {
  let top = 0
  for (const s of record.sessions())
    top = Math.max(top, Number((s.split(/[\\/]/).pop() ?? "").slice(0, 2)) || 0)
  return top + 1
}

/**
 * A workstream's Goal and Plan as they stood when its first session ended, written once to baseline.md when
 * session 02 starts and never edited after (records.frozen): every later change is a line under Changes.
 * Returns the file written, or null (not a workstream, already frozen, or no Goal and Plan to freeze).
 */
export function freezeBaseline(record: Rec, last: number): string | null {
  if (record.kind !== "workstream") return null
  const out = join(record.dir, "baseline.md")
  if (existsSync(out) || !existsSync(record.main)) return null
  const text = readFileSync(record.main, "utf-8").replaceAll("\r\n", "\n")
  const goal = section(text, "Goal")
  const plan = section(text, "Plan")
  if (!goal || !plan) return null
  const today = localDate()
  writeFileSync(
    out,
    `${frontMatter({ title: "Baseline", date: today, workstream: record.name })}# Baseline

The Goal and Plan as session ${String(last).padStart(2, "0")} left them, frozen on ${today} when the next session started.
Never edited: every change since is a line in plan.md's Changes section.

## Goal

${goal}

## Plan

${plan}
`,
  )
  return out
}

/** Whether a new session reopens this record: archived (it went quiet), or closed automatically. */
export function reopensOnSession(record: Rec): boolean {
  return (
    record.status === "archived" ||
    (record.status === "done" && String(record.meta.closed ?? "").includes("automatically"))
  )
}

export async function addSession(root: string, record: Rec, angle: string, author?: string): Promise<string> {
  const nn = nextSessionNumber(record)
  if (nn > 99) throw new RecordError("a record holds at most 99 sessions")
  if (nn >= 2) freezeBaseline(record, nn - 1)
  if (reopensOnSession(record)) {
    let text = readFileSync(record.main, "utf-8")
    text = setFrontMatterKey(text, "status", "open")
    text = setFrontMatterKey(text, "reopened", localDate())
    writeFileSync(record.main, text)
  }
  const who = handleOf(author ?? (await me(root)))
  mkdirSync(join(record.dir, "sessions"), { recursive: true })
  const path = join(record.dir, "sessions", `${String(nn).padStart(2, "0")}-${who}-${angleSlug(angle)}.md`)
  const meta: YamlMap = { session: nn, angle, date: localDate(), author: who }
  writeFileSync(path, frontMatter(meta) + SESSION_TEMPLATES[record.kind](String(nn).padStart(2, "0"), angle))
  return path
}

/**
 * Set a record's status (and summary). `note` says why, kept with the date in the front matter: `archived:` for
 * an archive, `closed:` for done or paused. `extra` sets more keys (e.g. `outcome: pending` on an automatic close).
 */
export function setStatus(
  record: Rec,
  status: string,
  summary?: string,
  opts: { note?: string; extra?: Record<string, string> } = {},
) {
  if (!STATUSES.includes(status as Status))
    throw new RecordError(`status must be one of ${STATUSES.join(", ")}`)
  let text = readFileSync(record.main, "utf-8")
  text = setFrontMatterKey(text, "status", status)
  if (summary) text = setFrontMatterKey(text, "summary", summary)
  if (opts.note && status !== "open")
    text = setFrontMatterKey(
      text,
      status === "archived" ? "archived" : "closed",
      `${localDate()}: ${opts.note}`,
    )
  for (const [k, v] of Object.entries(opts.extra ?? {})) text = setFrontMatterKey(text, k, v)
  writeFileSync(record.main, text)
}

export interface Problem {
  file: string
  message: string
}

/** What a later reader would trip over. */
export function lint(record: Rec): Problem[] {
  const problems: Problem[] = []
  const mainName = KINDS[record.kind].main
  if (record.meta.broken) problems.push({ file: mainName, message: "front matter does not parse" })
  const sessions = record.sessions()
  if (!sessions.length) problems.push({ file: mainName, message: "no session file" })
  const sessionsDir = join(record.dir, "sessions")
  if (existsSync(sessionsDir))
    for (const f of readdirSync(sessionsDir).toSorted())
      if (f.endsWith(".md") && !SESSION_FILE.test(f))
        problems.push({
          file: `sessions/${f}`,
          message:
            "not named NN-<author>-<angle>.md, so it is not read as a session: make sessions with `wh record session`",
        })
  const byNumber = new Map<string, string[]>()
  for (const s of sessions) {
    const f = s.split(/[\\/]/).pop() ?? s
    byNumber.set(f.slice(0, 2), [...(byNumber.get(f.slice(0, 2)) ?? []), f])
  }
  for (const [nn, files] of byNumber)
    if (files.length > 1)
      problems.push({
        file: `sessions/${files.join(", ")}`,
        message: `session number ${nn} is used ${files.length} times: one number per session (\`wh record session\` picks the next)`,
      })
  for (const s of sessions) {
    const name = `sessions/${s.split(/[\\/]/).pop() ?? s}`
    const text = readFileSync(s, "utf-8")
    let meta: YamlMap | null = null
    try {
      meta = splitFrontMatter(text).meta
    } catch {
      problems.push({ file: name, message: "front matter does not parse" })
    }
    if (meta && !text.startsWith("---"))
      problems.push({
        file: name,
        message: "no front matter (session, angle, date, author): make sessions with `wh record session`",
      })
    else if (meta && !meta.author) problems.push({ file: name, message: "front matter has no author" })
    const handoff = section(text, "Hand-off")
    const m = /^(?:[-*+][ \t]+)?(?:\*\*|__)?Only on this machine:(?:\*\*|__)?[ \t]*(.*)$/m.exec(handoff)
    if (!m) problems.push({ file: name, message: "Hand-off has no 'Only on this machine' line" })
    else if (!(m[1] ?? "").trim() && !handoff.slice((m.index ?? 0) + m[0].length).trim())
      problems.push({
        file: name,
        message: "Hand-off: 'Only on this machine' is empty (write 'none' if nothing)",
      })
    if (/(?:^|[\s(`])(?:\/tmp\/|\/var\/folders\/|%TEMP%|\\AppData\\Local\\Temp\\)/.test(text))
      problems.push({ file: name, message: "points at a temp folder; evidence belongs in evidence/" })
    // A finished session (not the latest) should say what comes next.
    if (
      s !== sessions.at(-1) &&
      m &&
      /^(?:[-*+][ \t]+)?(?:\*\*|__)?Next:(?:\*\*|__)?[ \t]*$/m.test(handoff)
    ) {
      const after = handoff
        .slice(handoff.search(/Next:/) + 5)
        .split("\n")
        .slice(1)
        .join("\n")
      if (!after.trim() || after.trim().startsWith("Only on this machine"))
        problems.push({ file: name, message: "Hand-off: 'Next:' is empty" })
    }
  }
  problems.push(...templateLeft(record, sessions.length), ...evidenceProblems(record))
  return problems
}

/** Template text a later reader would trip over: checked once a record has moved on (a second session, or done). */
function templateLeft(record: Rec, sessions: number): Problem[] {
  if (sessions < 2 && record.status !== "done") return []
  let text = ""
  try {
    text = readFileSync(record.main, "utf-8")
  } catch {
    return []
  }
  const mainName = KINDS[record.kind].main
  const out: Problem[] = []
  if (text.includes("What prompted this, in a few lines."))
    out.push({
      file: mainName,
      message: "still has the template's placeholder text: fill in Context or Goal",
    })
  if (/^\s*[-*] \[ \][ \t]*$/m.test(section(text, "Plan")))
    out.push({ file: mainName, message: "Plan has an empty item left from the template" })
  if (record.kind === "workstream" && /^- \*\*Done means:\*\*[ \t]*$/m.test(section(text, "Goal")))
    out.push({ file: mainName, message: "Goal has no 'Done means': say what finished looks like" })
  if (record.status === "done" && text.includes("Written when the user says to consolidate"))
    out.push({ file: mainName, message: "done, but the Conclusion is still the template's text" })
  return out
}

const MD_LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const CODE_EVIDENCE = /(?<!\[)`((?:\.\.\/)?evidence\/[^`\s]+)`(?!\]\()/g

/** The record's Markdown files: the main file and its sessions (and baseline, notes at the top). */
function recordDocs(record: Rec): string[] {
  const top = existsSync(record.dir)
    ? readdirSync(record.dir)
        .filter((f) => f.endsWith(".md") || f.endsWith(".mdx"))
        .map((f) => join(record.dir, f))
    : []
  return [...top, ...record.sessions()]
}

function walkFiles(dir: string, base = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir).toSorted()) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walkFiles(p, base, out)
    else if (name !== ".gitkeep" && name !== ".DS_Store") out.push(relPosix(p, base))
  }
  return out
}

/** Evidence named as code instead of linked, links to files that do not exist, evidence nothing mentions. */
function evidenceProblems(record: Rec): Problem[] {
  const out: Problem[] = []
  let mentions = ""
  for (const f of recordDocs(record)) {
    let text: string
    try {
      text = readFileSync(f, "utf-8")
    } catch {
      continue
    }
    mentions += `\n${text}`
    const name = relPosix(f, record.dir)
    const here = dirname(f)
    for (const m of text.matchAll(CODE_EVIDENCE)) {
      const target = m[1] ?? ""
      if (existsSync(resolve(here, target)) || existsSync(join(record.dir, target.replace(/^\.\.\//, ""))))
        out.push({
          file: name,
          message: `names ${target} as code; link it so the page opens it (wh record lint --fix)`,
        })
    }
    for (const m of text.matchAll(MD_LINK)) {
      const target = (m[1] ?? "").split("#")[0] ?? ""
      if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(target)) continue
      let decoded = target
      try {
        decoded = decodeURIComponent(target)
      } catch {
        // keep it as written
      }
      if (!existsSync(resolve(here, decoded)))
        out.push({ file: name, message: `links to ${target}, which does not exist` })
    }
  }
  for (const f of walkFiles(join(record.dir, "evidence"))) {
    const base = f.split("/").pop() ?? f
    if (!mentions.includes(f) && !mentions.includes(base))
      out.push({
        file: `evidence/${f}`,
        message: "nothing in the record mentions it: link it from the session that made it",
      })
  }
  return out
}

/** Turn evidence named as code (`evidence/x.csv`) into links, in the record's Markdown files. Returns how many. */
function linkEvidence(record: Rec, here: string, whole: string, target: string): string | null {
  const inRecord = target.replace(/^\.\.\//, "")
  if (!existsSync(join(record.dir, inRecord))) return null
  const rel = relPosix(join(record.dir, inRecord), here)
  return `[\`${inRecord}\`](${rel.split("/").map(encodeURIComponent).join("/")})`
}

export function fixEvidenceLinks(record: Rec): number {
  let n = 0
  for (const f of recordDocs(record)) {
    const text = readFileSync(f, "utf-8")
    const here = dirname(f)
    const found = [...text.matchAll(CODE_EVIDENCE)]
    let next = text
    for (const m of found.toReversed()) {
      const link = linkEvidence(record, here, m[0], m[1] ?? "")
      if (!link || m.index === undefined) continue
      next = next.slice(0, m.index) + link + next.slice(m.index + m[0].length)
      n++
    }
    if (next !== text) writeFileSync(f, next)
  }
  return n
}

/** The record's evidence as Markdown links, relative to its main file (or to its sessions/ folder). */
export function evidenceLinks(record: Rec, fromSessions = false): string[] {
  return walkFiles(join(record.dir, "evidence")).map((f) => {
    const rel = `${fromSessions ? "../" : ""}evidence/${f}`
    return `- [${f}](${rel
      .split("/")
      .map((p) => (p === ".." ? p : encodeURIComponent(p)))
      .join("/")})`
  })
}

const WORD = /[a-z0-9][a-z0-9-]{2,}[a-z0-9]|[a-z0-9]{3}/g
const STOP = new Set(
  (
    "the and for with that this from into onto over what when where which while why how who whom are was were " +
    "been being have has had does did doing not but can could should would will shall may might must its it's " +
    "our ours your yours their theirs them they then than there here about above after again against all also " +
    "any because before below between both each few more most other some such only own same very just now " +
    "out off once under until again lets let let's please need needs want wants make made get got see look " +
    "check fix add use using used new one two yes no okay thanks continue start work working record records " +
    "session sessions plan goal context hand-off handoff next machine only none open done"
  ).split(" "),
)

function words(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? []).filter((w) => !STOP.has(w))
}

/** What a prompt is matched against: names, summary, ticket, the main file's sections, the latest Hand-off. */
function matchText(r: Rec): { strong: string; body: string } {
  let main = ""
  try {
    main = readFileSync(r.main, "utf-8")
  } catch {
    // a record without a readable main file is matched on its name
  }
  const body = ["Goal", "Plan", "Context", "Where it stands", "Conclusion", "Outcome"].map((h) =>
    section(main, h),
  )
  const sessions = r.sessions()
  const latest = sessions.at(-1)
  if (latest)
    try {
      body.push(section(readFileSync(latest, "utf-8"), "Hand-off"))
    } catch {
      // unreadable session
    }
  body.push(sessions.map((f) => (f.split(/[\\/]/).pop() ?? "").replace(/\.md$/, "")).join(" "))
  return {
    strong: `${r.slug.replaceAll("-", " ")} ${r.title} ${String(r.meta.summary ?? "")} ${r.ticket}`,
    body: body.join(" "),
  }
}

/**
 * Records a prompt probably continues, best first. Words count by how rare they are among records (a word every
 * record has says nothing), twice in the name, title, summary or ticket. The record's ticket key or slug in the
 * prompt wins outright. Done records count at 0.6 and archived ones at 0.8, so a returning user can resume one
 * (a new session reopens an archived record).
 */
export function match(root: string, prompt: string, limit = 3): Rec[] {
  const lower = prompt.toLowerCase()
  const asked = new Set(words(prompt))
  // A recipe runs on a schedule; it is never "the record this prompt continues".
  const all = allRecords(root).filter((r) => r.kind !== "recipe")
  if (!all.length) return []
  const docs = all.map((r) => {
    const t = matchText(r)
    return { r, strong: new Set(words(t.strong)), body: new Set(words(t.body)) }
  })
  const df = new Map<string, number>()
  for (const d of docs) for (const w of new Set([...d.strong, ...d.body])) df.set(w, (df.get(w) ?? 0) + 1)
  const idf = (w: string) => Math.log((all.length + 1) / ((df.get(w) ?? 0) + 1)) + 1
  const scored: [number, Rec][] = []
  for (const { r, strong, body } of docs) {
    let score = 0
    let hits = 0
    for (const w of asked) {
      if (strong.has(w)) {
        score += 2 * idf(w)
        hits++
      } else if (body.has(w)) {
        score += idf(w)
        hits++
      }
    }
    const ticket = r.ticket.toLowerCase()
    if (
      ticket &&
      new RegExp(`(^|[^a-z0-9])${ticket.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(lower)
    )
      score += 100
    else if (r.slug && lower.includes(r.slug)) score += 20
    else if (hits < 2) continue
    if (r.status === "done") score *= 0.6
    else if (r.status === "archived") score *= 0.8
    if (score >= 3) scored.push([score, r])
  }
  return scored
    .toSorted((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name))
    .slice(0, limit)
    .map(([, r]) => r)
}

export interface TidyItem {
  record: Rec
  idle: number
  suggestion: "archive" | "park" | "close" | "keep"
  why: string
}

/**
 * Records that went quiet or look finished, each with a suggestion. The user decides; nothing changes here.
 * `me` limits it to records whose latest session is yours (team mode); `finished` (key → why) adds records that
 * look finished whatever their age; `snoozed` leaves out records kept in an earlier tidy.
 */
export function tidy(
  root: string,
  dormantAfterDays: number,
  today: Date = new Date(),
  opts: { me?: string; finished?: Record<string, string>; snoozed?: (r: Rec) => boolean } = {},
): TidyItem[] {
  const out: TidyItem[] = []
  for (const r of allRecords(root)) {
    // A recipe is not quiet when it does not run; `wh recipe health` says what is wrong with it.
    if (r.kind === "recipe") continue
    if (r.status !== "open" && r.status !== "paused") continue
    if (opts.snoozed?.(r)) continue
    if (opts.me && r.owner() && r.owner() !== opts.me) continue
    const idle = r.daysIdle(today)
    const done = opts.finished?.[r.key]
    if (done) {
      out.push({ record: r, idle, suggestion: "close", why: done })
      continue
    }
    if (idle < dormantAfterDays) continue
    const text = existsSync(r.main) ? readFileSync(r.main, "utf-8") : ""
    const unticked = (text.match(/^\s*- \[ \]\s*\S/gm) ?? []).length
    const ticked = (text.match(/^\s*- \[x\]/gim) ?? []).length
    let suggestion: TidyItem["suggestion"] = "archive"
    let why = `no session for ${idle} days`
    if (r.kind === "workstream" && ticked > 0 && unticked === 0) {
      suggestion = "close"
      why = `every Plan item is ticked; quiet for ${idle} days`
    } else if (r.status === "open" && idle < dormantAfterDays * 2) {
      suggestion = "park"
      why = `quiet for ${idle} days; park it if it waits on something`
    }
    out.push({ record: r, idle, suggestion, why })
  }
  return out.toSorted((a, b) => b.idle - a.idle)
}

/** Modification time of a file, 0 when it does not exist. */
export function mtime(p: string): number {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}
