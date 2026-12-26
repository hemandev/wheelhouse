// Reads records/ for the site: front matter, sessions and evidence of every investigation, workstream and report.
// A reader of its own (not the kernel's) so the site only depends on the folder layout and front matter keys.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { normDate, posixRelative, walkFiles } from "./util.ts"

export type Kind = string
export type Status = "open" | "paused" | "done" | "archived"

export interface KindSpec {
  kind: Kind
  folder: string
  main: string
  label: string
  plural: string
}

export const KINDS: KindSpec[] = [
  {
    kind: "investigation",
    folder: "investigations",
    main: "investigation.md",
    label: "Investigation",
    plural: "Investigations",
  },
  { kind: "workstream", folder: "workstreams", main: "plan.md", label: "Workstream", plural: "Workstreams" },
  { kind: "report", folder: "reports", main: "report.mdx", label: "Report", plural: "Reports" },
  { kind: "recipe", folder: "recipes", main: "recipe.md", label: "Recipe", plural: "Recipes" },
]

/** A kind the ops repo added (`site.kinds` in config.yaml): the shape before it gains `kind`. */
export interface ExtraKind {
  name: string
  folder: string
  main: string
  label: string
  plural: string
}

/**
 * Kinds this ops repo added (`site.kinds`), set once by the build before anything is read. A module-level
 * registry rather than a parameter threaded through every page, so kindInfo keeps working everywhere.
 */
let extraKinds: KindSpec[] = []

export function setKinds(specs: readonly ExtraKind[]) {
  extraKinds = specs.map((s) => ({ ...s, kind: s.name }))
}

export function allKinds(): KindSpec[] {
  return [...KINDS, ...extraKinds]
}

export const STATUSES: Status[] = ["open", "paused", "done", "archived"]

export interface FrontMatter {
  meta: Record<string, unknown>
  body: string
  error?: string
}

export interface Session {
  file: string
  name: string
  number: number
  angle: string
  date: string
  author: string
  title: string
  body: string
  next: string
}

export interface Evidence {
  rel: string
  abs: string
  size: number
}

/** A top-level Markdown document in a record folder: `baseline.md`, findings, notes. */
export interface Doc {
  rel: string
  name: string
  title: string
}

export interface RecordEntry {
  kind: Kind
  folder: string
  dirName: string
  slug: string
  path: string
  abs: string
  mainFile: string
  meta: Record<string, unknown>
  title: string
  status: Status
  date: string
  author: string
  /** Everyone who opened or worked the record (`authors:`, else just `author:`). */
  authors: string[]
  summary: string
  share: boolean
  form: string
  related: string
  /** The tracker key (`issue:` or the older `jira:`), shown as a chip linking the tracker. */
  issue: string
  /** Records this one belongs with (`links:`, or a workstream's `investigations:`), as `folder/dir`. */
  links: string[]
  docs: Doc[]
  body: string
  sessions: Session[]
  evidence: Evidence[]
  lastActivity: string
  /**
   * When the record last changed on the records branch (Unix seconds, from git; 0 when git has no history for it,
   * e.g. a shallow checkout). Orders records active on the same day: `lastActivity` is a date only.
   */
  changedAt: number
  next: string
  looksFinished: boolean
  error?: string
}

/**
 * The last commit time of every record folder (`<folder>/<dir>`) in a records checkout, from one `git log`.
 * Empty when it is not a git checkout or git is missing: ordering then falls back to dates.
 */
export function changeTimes(recordsDir: string): Map<string, number> {
  const out = new Map<string, number>()
  try {
    const r = Bun.spawnSync(["git", "log", "--format=%x00%ct", "--name-only", "--no-renames", "HEAD"], {
      cwd: recordsDir,
      stdout: "pipe",
      stderr: "ignore",
    })
    if (r.exitCode !== 0) return out
    let time = 0
    for (const line of r.stdout.toString().split("\n")) {
      if (line.startsWith("\0")) time = Number(line.slice(1)) || 0
      else if (line) {
        const [folder, dir] = line.split("/")
        // Newest first: the first time a folder shows up is its last change.
        if (folder && dir && line.includes("/", folder.length + 1) && !out.has(`${folder}/${dir}`))
          out.set(`${folder}/${dir}`, time)
      }
    }
  } catch {
    // no git: dates only
  }
  return out
}

export function readFrontMatter(raw: string): FrontMatter {
  const text = raw.replaceAll("\r\n", "\n")
  if (!text.startsWith("---\n")) return { meta: {}, body: text }
  const end = text.indexOf("\n---", 4)
  if (end === -1) return { meta: {}, body: text, error: "front matter has no closing ---" }
  const yaml = text.slice(4, end)
  const after = text.indexOf("\n", end + 4)
  const body = after === -1 ? "" : text.slice(after + 1)
  try {
    const meta = Bun.YAML.parse(yaml)
    if (meta == null) return { meta: {}, body }
    if (typeof meta !== "object" || Array.isArray(meta))
      return { meta: {}, body, error: "front matter is not a mapping" }
    return { meta: meta as Record<string, unknown>, body }
  } catch (error) {
    return { meta: {}, body, error: `front matter does not parse: ${(error as Error).message}` }
  }
}

const str = (v: unknown) => (v == null ? "" : String(v).trim())
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? [str(v)] : []

/** `investigations/2026-11-12-x`, `records/investigations/2026-11-12-x/` — one shape: `folder/dir`. */
const linkRef = (v: unknown): string =>
  str(v)
    .replace(/^records\//, "")
    .replace(/\/+$/, "")
    .replace(/\/(?:investigation|plan|report)(?:\.mdx?)?$/, "")

// The first useful line of a Hand-off: not a comment, a parenthesis or a bare label.
export function nextStep(body: string): string {
  const m = body.match(/^##\s+Hand-off\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m)
  if (!m?.[1]) return ""
  for (const raw of m[1].split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "")
    if (!line || line.startsWith("<!--") || line.startsWith("(") || /^[^:]{1,40}:$/.test(line)) continue
    if (/^only on this machine:/i.test(line)) continue
    return line.replace(/^next:\s*/i, "")
  }
  return ""
}

function section(body: string, heading: string): string {
  const re = new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, "m")
  return body.match(re)?.[1]?.trim() ?? ""
}

const NOT_CONCLUDED = ["written when the user says to consolidate"]

function looksFinished(kind: Kind, body: string, notConcluded: readonly string[]): boolean {
  if (kind === "recipe") return false
  if (kind === "workstream") {
    const plan = section(body, "Plan")
    return /^\s*[-*] \[[xX]\]/m.test(plan) && !/^\s*[-*] \[ \]/m.test(plan)
  }
  if (kind === "investigation") {
    const c = section(body, "Conclusion")
    // A conclusion that only says it is not written yet (the template line, or the ops repo's own wording)
    // is not a conclusion.
    const placeholders = [...NOT_CONCLUDED, ...notConcluded.map((p) => p.toLowerCase())]
    return c.length > 0 && !placeholders.some((p) => c.toLowerCase().startsWith(p))
  }
  return false
}

function readSessions(dir: string): Session[] {
  const sdir = join(dir, "sessions")
  if (!existsSync(sdir)) return []
  const out: Session[] = []
  for (const file of readdirSync(sdir).toSorted()) {
    if (!/^\d{2}-.*\.md$/.test(file)) continue
    const fm = readFrontMatter(readFileSync(join(sdir, file), "utf-8"))
    const name = file.replace(/\.md$/, "")
    const number = Number(fm.meta.session) || Math.trunc(Number(file.slice(0, 2)))
    const angle = str(fm.meta.angle) || name.slice(3).replaceAll("-", " ")
    const title =
      fm.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? `Session ${String(number).padStart(2, "0")}: ${angle}`
    out.push({
      file: join(sdir, file),
      name,
      number,
      angle,
      date: normDate(fm.meta.date),
      author: str(fm.meta.author),
      title,
      body: fm.body,
      next: nextStep(fm.body),
    })
  }
  return out.toSorted((a, b) => a.number - b.number)
}

function readDocs(dir: string, main: string): Doc[] {
  return readdirSync(dir)
    .filter((f) => /^(?!sessions$|evidence$).+\.mdx?$/i.test(f) && f !== main)
    .toSorted()
    .map((f) => {
      const fm = readFrontMatter(readFileSync(join(dir, f), "utf-8"))
      return {
        rel: f,
        name: f.replace(/\.mdx?$/i, ""),
        title:
          str(fm.meta.title) ||
          fm.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ||
          f.replace(/\.mdx?$/i, "").replaceAll(/[-_]/g, " "),
      }
    })
}

function readEvidence(dir: string): Evidence[] {
  const edir = join(dir, "evidence")
  if (!existsSync(edir)) return []
  return walkFiles(edir)
    .filter((p) => basename(p) !== ".gitkeep")
    .map((abs) => ({ abs, rel: posixRelative(edir, abs), size: statSync(abs).size }))
}

export interface ReadOptions {
  /** Lines that mean "no conclusion yet" in this ops repo's wording (`site.not_concluded`). */
  notConcluded?: readonly string[]
  /** Last change per record folder (`changeTimes`); readRecords fills it in. */
  changes?: ReadonlyMap<string, number>
}

export function readRecord(
  recordsDir: string,
  kind: Kind,
  dirName: string,
  opts: ReadOptions = {},
): RecordEntry | null {
  const k = allKinds().find((x) => x.kind === kind)
  if (!k) return null
  const abs = join(recordsDir, k.folder, dirName)
  const mainFile = join(abs, k.main)
  if (!existsSync(mainFile)) return null
  const fm = readFrontMatter(readFileSync(mainFile, "utf-8"))
  const meta = fm.meta
  const authors = [...new Set([...list(meta.authors), ...list(meta.author)])]
  const slug = dirName.replace(/^\d{4}-\d{2}-\d{2}-/, "")
  const date = normDate(meta.date) || normDate(dirName)
  const sessions = readSessions(abs)
  const status = STATUSES.includes(str(meta.status) as Status) ? (str(meta.status) as Status) : "open"
  const lastActivity = [date, ...sessions.map((s) => s.date)].filter(Boolean).toSorted().at(-1) ?? date
  const title = str(meta.title) || fm.body.match(/^#\s+(.+)$/m)?.[1]?.trim() || slug
  const latest = sessions.toReversed().find((s) => s.next)
  return {
    kind,
    folder: k.folder,
    dirName,
    slug,
    path: `${k.folder}/${dirName}`,
    abs,
    mainFile,
    meta,
    title,
    status,
    date,
    author: str(meta.author) || (authors.length ? (authors[0] as string) : ""),
    authors,
    summary: str(meta.summary),
    share: meta.share !== false,
    form: str(meta.form),
    related: linkRef(meta.record),
    issue: str(meta.issue) || str(meta.jira),
    links: [...list(meta.links), ...list(meta.investigations).map(linkRef)].filter(Boolean),
    docs: readDocs(abs, k.main),
    body: fm.body,
    sessions,
    evidence: readEvidence(abs),
    lastActivity,
    changedAt: opts.changes?.get(`${k.folder}/${dirName}`) ?? 0,
    next: latest?.next ?? "",
    looksFinished: looksFinished(kind, fm.body, opts.notConcluded ?? []),
    error: fm.error,
  }
}

export function readRecords(root: string, opts: ReadOptions = {}): RecordEntry[] {
  const recordsDir = join(root, "records")
  const out: RecordEntry[] = []
  const read = { ...opts, changes: opts.changes ?? changeTimes(recordsDir) }
  for (const k of allKinds()) {
    const dir = join(recordsDir, k.folder)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir).toSorted()) {
      if (!statSync(join(dir, name)).isDirectory()) continue
      const r = readRecord(recordsDir, k.kind, name, read)
      if (r) out.push(r)
    }
  }
  return out
}

export function kindInfo(kind: Kind): KindSpec {
  const k = allKinds().find((x) => x.kind === kind)
  if (!k) throw new Error(`unknown kind ${kind}`)
  return k
}
