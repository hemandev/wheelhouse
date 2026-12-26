// The search index the site ships (assets/search-index.js, loaded on the first search): each published record,
// and its parts — its own text, every session, every document and every Markdown evidence note — as prose,
// without code blocks or big tables, each capped. Only what the site already publishes goes in: the build hands
// it the same records (and the same evidence files) it renders.

import type { IndexPart, IndexRecord, SearchIndex } from "../client/search-core.ts"
import { plainText } from "../markdown.ts"
import type { RecordEntry } from "../records.ts"

/** Most text kept of any one part: a long session is still found by what it says first. */
export const PART_CAP = 20_000
/** A table with more rows than this is data, not prose: left out of the index. */
const BIG_TABLE = 8

/** Prose of rendered HTML for the index: no headings, code blocks, table headers or big tables. */
export function indexText(html: string, cap = PART_CAP): string {
  const text = plainText(
    html
      .replaceAll(/<pre[\s\S]*?<\/pre>/g, " ")
      .replaceAll(/<table[\s\S]*?<\/table>/g, (t) =>
        (t.match(/<tr[\s>]/g)?.length ?? 0) > BIG_TABLE ? " " : t,
      )
      .replaceAll(/<h[1-6][\s\S]*?<\/h[1-6]>/g, " ")
      .replaceAll(/<thead>[\s\S]*?<\/thead>/g, " "),
  )
  if (text.length <= cap) return text
  const cut = text.lastIndexOf(" ", cap)
  return text.slice(0, cut > cap - 200 ? cut : cap)
}

const TRACKER_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/g

/** Tracker keys and `repo#123` refs in a record's text, so a search for one finds the record. */
export function searchRefs(r: RecordEntry, text: string): string {
  const out = new Set<string>()
  if (r.issue) out.add(r.issue)
  const all = `${text}\n${r.links.join(" ")}`
  for (const m of all.matchAll(TRACKER_KEY)) out.add(m[1] as string)
  for (const m of all.matchAll(/\b([\w.-]+#\d+)\b/g)) out.add(m[1] as string)
  return [...out].slice(0, 24).join(" ")
}

/**
 * Tracker keys a record is about, for a list page's ticket filter: its `issue:` key, and keys in its main text
 * whose project is one some record names in `issue:` (so `UTF-8` or `SHA-256` never read as tickets).
 */
export function ticketRefs(r: RecordEntry, projects: ReadonlySet<string>): string[] {
  const out = new Set<string>()
  if (r.issue) out.add(r.issue)
  for (const m of r.body.matchAll(TRACKER_KEY)) {
    const key = m[1] as string
    if (projects.has(key.slice(0, key.lastIndexOf("-")))) out.add(key)
  }
  return [...out]
}

/** Projects named by records' `issue:` keys (`PROJ` from `PROJ-123`). */
export function trackerProjects(records: RecordEntry[]): Set<string> {
  return new Set(
    records
      .map((r) => r.issue)
      .filter((k) => /^[A-Z][A-Z0-9]*-\d+$/.test(k))
      .map((k) => k.slice(0, k.lastIndexOf("-"))),
  )
}

/** Everyone on a record: its authors, and whoever wrote one of its sessions. */
export function peopleOf(r: RecordEntry): string[] {
  return [
    ...new Set([...(r.authors.length ? r.authors : [r.author]), ...r.sessions.map((s) => s.author)]),
  ].filter(Boolean)
}

export class IndexBuilder {
  private readonly records: IndexRecord[] = []
  private readonly parts: IndexPart[] = []

  /** Adds a record and its own text (rendered HTML); returns its position for its parts. */
  record(r: RecordEntry, o: { url: string; kind: string; html: string }): number {
    const text = indexText(o.html)
    const i = this.records.length
    this.records.push({
      t: r.title,
      u: o.url,
      k: o.kind,
      kn: r.kind,
      st: r.status,
      a: peopleOf(r),
      d: r.lastActivity,
      c: r.date,
      n: r.sessions.length,
      s: r.summary,
      x: r.next,
      rf: searchRefs(r, o.html),
    })
    this.parts.push({ r: i, y: "r", u: o.url, h: "", a: r.author, d: r.lastActivity, b: text })
    return i
  }

  part(record: number, p: Omit<IndexPart, "r" | "b"> & { html: string }) {
    const { html, ...rest } = p
    this.parts.push({ ...rest, r: record, b: indexText(html) })
  }

  build(): SearchIndex {
    return { v: 2, records: this.records, parts: this.parts }
  }
}

/** The index as the script the site loads (a script, not JSON, so it loads from file:// too). */
export function indexScript(index: SearchIndex): string {
  return `window.__whSearch=${JSON.stringify(index).replaceAll("</", "<\\/")};\n`
}
