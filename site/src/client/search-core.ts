// The search itself, free of the DOM so the browser script and the tests share one implementation. One engine
// (MiniSearch: prefix and fuzzy matching, field boosts) serves the palette, the search page and the list pages'
// search box. The index holds records and their parts (the record's own text, each session, each document and
// each Markdown evidence note); parts match on their own and roll up to their record, which matches when every
// term is found somewhere in it. `@person`, `is:`, `type:` and `after:`/`before:` filter.

import MiniSearch from "minisearch"

/** A record in the index: what a result shows, and what the operators filter on. */
export interface IndexRecord {
  /** Title. */
  t: string
  /** The record's page, relative to the site root. */
  u: string
  /** Kind label as shown ("Investigation", a report family's label). */
  k: string
  /** Kind name ("investigation", "report", an ops repo's own kind). */
  kn: string
  /** Status. */
  st: string
  /** Everyone on it: authors, and whoever wrote a session. */
  a: string[]
  /** Last activity (YYYY-MM-DD). */
  d: string
  /** Opened (YYYY-MM-DD). */
  c: string
  /** Number of sessions. */
  n: number
  /** Summary. */
  s: string
  /** Next step. */
  x: string
  /** Tracker keys and pull-request refs it mentions ("OPS-41 client#53383"). */
  rf: string
}

/** Something searched, belonging to one record: the record's own text, a session, a document, an evidence note. */
export interface IndexPart {
  /** The record's position in `records`. */
  r: number
  /** r: the record itself; s: a session; d: a document; e: an evidence note. */
  y: "r" | "s" | "d" | "e"
  /** Its page (or file), relative to the site root. */
  u: string
  /** A session's angle, a document's title, an evidence file's name; empty for the record itself. */
  h: string
  /** A session's author. */
  a: string
  /** Its date (the record's last activity for the record itself). */
  d: string
  /** Its text: prose only, capped. */
  b: string
}

export interface SearchIndex {
  v: 2
  records: IndexRecord[]
  parts: IndexPart[]
}

export interface Hit {
  rec: IndexRecord
  /** Position of the record in the index. */
  i: number
  score: number
  /** The part shown: the one covering most of the query, then scoring best. */
  best: IndexPart
  snippet: string
  /** Words to highlight: what matched in the text (a typo or a prefix match too). */
  terms: string[]
  /** Sessions of the record that match. */
  sessions: number
}

export const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036F]/g, "")
    .toLowerCase()

export const escapeRe = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

export function escapeHtml(s: string) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
}

// ---------------------------------------------------------------------------------------------------- query

/** One word of the query: a plain term, or `@person`, `is:status`, `type:kind`, `after:`/`before:` a date. */
export interface Token {
  term: string
  author?: string
  status?: string
  kind?: string
  after?: string
  before?: string
}

const OPERATOR = /^(?:@([\w.-]+)|(is|status|type|kind|after|before|since):([\w-]+))$/

export function parseQuery(query: string): Token[] {
  const out: Token[] = []
  for (const word of norm(query).split(/\s+/).filter(Boolean)) {
    const m = OPERATOR.exec(word)
    if (!m) {
      out.push({ term: word })
      continue
    }
    const [, at, op, value] = m
    if (at) out.push({ term: "", author: at })
    else if (op === "is" || op === "status") out.push({ term: "", status: value })
    else if (op === "type" || op === "kind") out.push({ term: "", kind: value })
    else if (op === "after" || op === "since") out.push({ term: "", after: value })
    else if (op === "before") out.push({ term: "", before: value })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- terms

const WORD = /[\p{L}\p{N}_]+(?:[-#.][\p{L}\p{N}_]+)*/gu
/** A tracker key (`OPS-41`) or a pull-request ref (`client#53383`): searched whole, never fuzzily. */
const REF = /^(?:[a-z][a-z0-9]*-\d+|[\w.-]+#\d+)$/

/** Words of a text: each word, and a tracker key or PR ref also whole (`ops-41` as well as `ops` and `41`). */
export function tokenize(text: string): string[] {
  const out: string[] = []
  for (const [w] of norm(text).matchAll(WORD)) {
    if (REF.test(w)) out.push(w)
    for (const part of w.split(/[-#.]/)) if (part) out.push(part)
  }
  return out
}

/** Words of a query: a key or ref stays whole, anything else splits as the text does. */
export function queryTerms(text: string): string[] {
  const out: string[] = []
  for (const [w] of norm(text).matchAll(WORD)) {
    if (REF.test(w)) out.push(w)
    else for (const part of w.split(/[-#.]/)) if (part.length > 1 || /\d/.test(part)) out.push(part)
  }
  return [...new Set(out)]
}

/** Edits a term may be away and still match: none under four characters or with a digit, one up to seven, two after. */
export function fuzziness(term: string): number {
  if (/\d/.test(term) || term.length < 4) return 0
  return term.length >= 8 ? 2 : 1
}

const BOOST = { title: 8, refs: 8, next: 3, summary: 3, heading: 2, main: 1.5, text: 1 }

// ---------------------------------------------------------------------------------------------------- engine

export interface Engine {
  index: SearchIndex
  ms: MiniSearch<{ id: number }>
}

export function createEngine(index: SearchIndex): Engine {
  const ms = new MiniSearch<{ id: number }>({
    fields: Object.keys(BOOST),
    extractField: (doc, field) => {
      if (field === "id") return String(doc.id)
      const p = index.parts[doc.id]
      if (!p) return ""
      if (p.y === "r") {
        const rec = index.records[p.r]
        if (!rec) return ""
        if (field === "title") return rec.t
        if (field === "refs") return rec.rf
        if (field === "summary") return rec.s
        if (field === "next") return rec.x
        if (field === "main") return p.b
        return ""
      }
      if (field === "heading") return p.h
      if (field === "text") return p.b
      return ""
    },
    tokenize,
    processTerm: (t) => (t.length > 1 || /\d/.test(t) ? t : null),
    searchOptions: {
      tokenize: queryTerms,
      processTerm: (t) => t,
      boost: BOOST,
      prefix: true,
      fuzzy: (term) => fuzziness(term) || false,
      combineWith: "OR",
    },
  })
  ms.addAll(index.parts.map((_, id) => ({ id })))
  return { index, ms }
}

const kindOk = (rec: IndexRecord, want: string) => {
  const w = want.replace(/s$/, "")
  const k = norm(rec.k)
  return norm(rec.kn) === w || k === w || k === want || k.startsWith(`${w} `) || k.startsWith(`${want} `)
}

/** Records (with their best part) that match a query; operators alone list what they select, newest first. */
export function search(engine: Engine, query: string, limit = 30): Hit[] {
  const { index } = engine
  const tokens = parseQuery(query)
  if (!tokens.length) return []
  const terms = queryTerms(
    tokens
      .filter((x) => x.term)
      .map((x) => x.term)
      .join(" "),
  )
  const sessionsOnly = tokens.some((x) => x.kind === "session" || x.kind === "sessions")
  const recOk = (rec: IndexRecord) =>
    tokens.every(
      (x) =>
        (!x.author || rec.a.some((p) => norm(p).includes(x.author as string))) &&
        (!x.status || rec.st === x.status) &&
        (!x.kind || x.kind === "session" || x.kind === "sessions" || kindOk(rec, x.kind)),
    )
  const partOk = (p: IndexPart) => {
    if (sessionsOnly && p.y !== "s") return false
    const day = p.d.slice(0, 10)
    return tokens.every((x) => (!x.after || day >= x.after) && (!x.before || (day !== "" && day <= x.before)))
  }

  // Operators alone: every record they select, with its newest part that passes.
  if (!terms.length) {
    const best = new Map<number, IndexPart>()
    for (const p of index.parts) {
      const rec = index.records[p.r]
      if (!rec || !recOk(rec) || !partOk(p)) continue
      const had = best.get(p.r)
      if (!had || (had.y !== "r" && (p.y === "r" || p.d > had.d))) best.set(p.r, p)
    }
    return [...best.entries()]
      .map(([i, p]): Hit => {
        const rec = index.records[i] as IndexRecord
        return { rec, i, score: 0, best: p, snippet: p.y === "r" ? rec.s : cut(p.b), terms: [], sessions: 0 }
      })
      .toSorted((a, b) => b.rec.d.localeCompare(a.rec.d) || a.rec.t.localeCompare(b.rec.t))
      .slice(0, limit)
  }

  interface Group {
    covered: Set<string>
    parts: { p: IndexPart; score: number; q: Set<string>; words: string[] }[]
  }
  const groups = new Map<number, Group>()
  for (const res of engine.ms.search(terms.join(" "))) {
    const p = index.parts[res.id as number]
    const rec = p && index.records[p.r]
    if (!p || !rec || !recOk(rec) || !partOk(p)) continue
    let g = groups.get(p.r)
    if (!g) {
      g = { covered: new Set(), parts: [] }
      groups.set(p.r, g)
    }
    for (const q of res.queryTerms) g.covered.add(q)
    g.parts.push({ p, score: res.score, q: new Set(res.queryTerms), words: res.terms })
  }
  const hits: Hit[] = []
  for (const [i, g] of groups) {
    // Every term somewhere in the record: in its title, a session, an evidence note.
    if (!terms.every((t) => g.covered.has(t))) continue
    const rec = index.records[i] as IndexRecord
    const ranked = g.parts.toSorted((a, b) => b.q.size - a.q.size || b.score - a.score)
    const top = ranked[0] as Group["parts"][number]
    const scores = g.parts.map((x) => x.score).toSorted((a, b) => b - a)
    const score = (scores[0] ?? 0) + 0.25 * scores.slice(1).reduce((s, x) => s + x, 0)
    const words = [...new Set([...top.words, ...terms])]
    hits.push({
      rec,
      i,
      score,
      best: top.p,
      snippet: snippet(top.p.b, words) || (top.p.y === "r" ? rec.s : ""),
      terms: [...new Set([...g.parts.flatMap((x) => x.words), ...terms])],
      sessions: g.parts.filter((x) => x.p.y === "s").length,
    })
  }
  return hits.toSorted((a, b) => b.score - a.score || b.rec.d.localeCompare(a.rec.d)).slice(0, limit)
}

/** Every record a query selects, by position, with its score: for a list page that filters its own rows. */
export function matchRecords(engine: Engine, query: string): Map<number, Hit> {
  return new Map(search(engine, query, Number.MAX_SAFE_INTEGER).map((h) => [h.i, h]))
}

// ---------------------------------------------------------------------------------------------------- display

export function mark(text: string, terms: string[]): string {
  const html = escapeHtml(text)
  const words = [...new Set(terms.filter((t) => t.length >= 2))].toSorted((a, b) => b.length - a.length)
  if (!words.length) return html
  const re = new RegExp(`(${words.map((t) => escapeRe(escapeHtml(t))).join("|")})`, "gi")
  // One pass over every term, longest first: a term never lands inside a <mark> already placed.
  return html.replaceAll(re, "<mark>$1</mark>")
}

const cut = (text: string, n = 180) => (text.length > n ? `${text.slice(0, n).trim()}\u2026` : text)

/** About 180 characters of the text around the first matching word. */
export function snippet(text: string, terms: string[]): string {
  const lower = norm(text)
  const at = terms
    .map((t) => {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(t)}`, "u").exec(lower)
      return re ? re.index + (re[1] ?? "").length : lower.indexOf(t)
    })
    .filter((i) => i >= 0)
  if (!at.length) return ""
  const i = Math.min(...at)
  // Whole words at both ends.
  let start = Math.max(0, i - 60)
  if (start > 0) {
    const space = text.indexOf(" ", start)
    if (space !== -1 && space < i) start = space + 1
  }
  let end = Math.min(text.length, i + 120)
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end)
    if (space > i) end = space
  }
  return `${start > 0 ? "\u2026" : ""}${text.slice(start, end).trim()}${end < text.length ? "\u2026" : ""}`
}

/** Where a hit leads: the part that matched (a session, a note), else the record. */
export const hitHref = (h: Hit) => h.best.u

/** A part's name as a result shows it: "Session 02 · check the mount", "Evidence · notes/timeline.md". */
export function partLabel(p: IndexPart): string {
  if (p.y === "s") {
    const n = /sessions\/(\d+)/.exec(p.u)?.[1]
    return `Session ${n ?? ""}${p.h ? ` · ${p.h}` : ""}`
  }
  if (p.y === "d") return `Document · ${p.h}`
  if (p.y === "e") return `Evidence · ${p.h}`
  return ""
}
