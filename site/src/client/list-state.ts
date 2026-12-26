// The list pages' filter bar as data, free of the DOM: its state, that state as a URL query and back, and which
// rows it shows in what order. The browser script reads rows from data-* attributes and applies the result.

export const STATUS_FILTERS = ["active", "open", "paused", "done", "archived", "all"] as const
export type StatusFilter = (typeof STATUS_FILTERS)[number]
export const SORTS = ["activity", "newest", "sessions"] as const
export type Sort = (typeof SORTS)[number]

export interface ListState {
  /** The search box: words and operators, as the search page takes them. */
  q: string
  status: StatusFilter
  /** A person's name, "mine" (the reader's remembered name), or "" for everyone. */
  by: string
  /** A tracker key, or "" for any. */
  ref: string
  sort: Sort
}

export const DEFAULT_STATE: ListState = { q: "", status: "active", by: "", ref: "", sort: "activity" }

/** A row as the filters see it. */
export interface Row {
  /** The record's path, as the search index has it. */
  path: string
  status: string
  /** Authors and session authors. */
  people: string[]
  refs: string[]
  created: string
  sessions: number
  /** Position in the server's order (last activity first). */
  order: number
}

export function readState(search: string): ListState {
  const p = new URLSearchParams(search)
  const status = p.get("status") ?? ""
  const sort = p.get("sort") ?? ""
  return {
    q: p.get("q") ?? "",
    status: (STATUS_FILTERS as readonly string[]).includes(status)
      ? (status as StatusFilter)
      : DEFAULT_STATE.status,
    by: p.get("by") ?? "",
    ref: p.get("ref") ?? "",
    sort: (SORTS as readonly string[]).includes(sort) ? (sort as Sort) : DEFAULT_STATE.sort,
  }
}

/** The state as a query string ("" or "?q=…"), defaults left out so a plain list keeps a plain URL. */
export function writeState(s: ListState): string {
  const p = new URLSearchParams()
  if (s.q.trim()) p.set("q", s.q.trim())
  if (s.status !== DEFAULT_STATE.status) p.set("status", s.status)
  if (s.by) p.set("by", s.by)
  if (s.ref) p.set("ref", s.ref)
  if (s.sort !== DEFAULT_STATE.sort) p.set("sort", s.sort)
  const q = p.toString()
  return q ? `?${q}` : ""
}

export function statusMatches(filter: StatusFilter, status: string): boolean {
  if (filter === "all") return true
  if (filter === "active") return status === "open" || status === "paused"
  return status === filter
}

/** The person a `by` value means: "mine" is the reader's remembered name (none remembered: everyone). */
export function personOf(by: string, me: string): string {
  return by === "mine" ? me : by
}

export interface Applied {
  /** Rows to show, in order. */
  shown: Row[]
  /** For each status chip, how many rows it would show with the other filters as they are. */
  counts: Record<StatusFilter, number>
}

/**
 * Which rows the state shows, and in what order. `matches` is the search result for `q` (row paths), or null when
 * there is no query to search.
 */
export function applyState(
  rows: Row[],
  s: ListState,
  opts: { me?: string; matches?: ReadonlySet<string> | null } = {},
): Applied {
  const person = personOf(s.by, opts.me ?? "").toLowerCase()
  const ref = s.ref.toLowerCase()
  const rest = rows.filter(
    (r) =>
      (!opts.matches || opts.matches.has(r.path)) &&
      (!person || r.people.some((p) => p.toLowerCase() === person)) &&
      (!ref || r.refs.some((x) => x.toLowerCase() === ref)),
  )
  const counts = Object.fromEntries(
    STATUS_FILTERS.map((f) => [f, rest.filter((r) => statusMatches(f, r.status)).length]),
  ) as Record<StatusFilter, number>
  const shown = rest.filter((r) => statusMatches(s.status, r.status)).toSorted(sorter(s.sort))
  return { shown, counts }
}

function sorter(sort: Sort): (a: Row, b: Row) => number {
  if (sort === "newest") return (a, b) => b.created.localeCompare(a.created) || a.order - b.order
  if (sort === "sessions") return (a, b) => b.sessions - a.sessions || a.order - b.order
  return (a, b) => a.order - b.order
}
