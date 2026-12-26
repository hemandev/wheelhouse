// What each list pane shows: one Item per row, with its cells, a preview and the folder or file it points at.
// Pure: no terminal, no processes.

import { join } from "node:path"
import type { Line, Tone } from "./text.ts"
import { fit, width, wrap } from "./text.ts"
import type { Check, Checkout, Dashboard, DashRecord, Pane, Signal, SkillInfo } from "./types.ts"

export type ItemKind = "checkout" | "record" | "signal" | "skill" | "registry" | "duplicate" | "check"

export interface Item {
  id: string
  kind: ItemKind
  /** What the details panel is titled with. */
  name: string
  /** A one-character status mark at the start of the row, and its colour. */
  icon: string
  iconTone: Tone
  cells: string[]
  /** Colour per cell; unset cells are plain text. */
  cellTones?: (Tone | undefined)[]
  /** The row's overall state: what the icon's colour says. */
  tone: Tone
  /** Lowercased text the filter matches against. */
  search: string
  preview: [label: string, value: string][]
  /** Folder for lazygit, a shell or the file manager. */
  dir?: string
  /** File for the editor. */
  file?: string
  /** Record slug, for starting an agent on it. */
  slug?: string
  /** What `--pick` prints. */
  pick?: string
  /** A url: repo worktree `wh wt rm` can remove (to the trash): its id. */
  removable?: string
  /** Recipes only: the schedule and enabled state that apply on this machine. */
  recipe?: { enabled: boolean; schedule: string }
  /** A row with no folder to act on (a url: repo not cloned here): what the folder keys say instead. */
  absent?: string
}

export interface Column {
  title: string
  /** Widest the column grows to. */
  max: number
  align?: "left" | "right"
  /** Gives up width first when the row does not fit (default: the last column). */
  shrink?: boolean
}

export interface ListOptions {
  onlyChanges: boolean
  allChecks: boolean
  /** Repos: also the url: repos not cloned here (hidden by default). */
  allRepos: boolean
}

export type ListPane = Exclude<Pane, "home">

export const COLUMNS: Record<ListPane, Column[]> = {
  repos: [
    { title: "CHECKOUT", max: 40, shrink: true },
    { title: "BRANCH", max: 32 },
    { title: "SYNC", max: 9 },
    { title: "CHANGES", max: 7, align: "right" },
    { title: "STATE", max: 12 },
    { title: "AGE", max: 5, align: "right" },
  ],
  records: [
    { title: "TITLE", max: 200, shrink: true },
    { title: "KIND", max: 13 },
    { title: "STATUS", max: 10 },
    { title: "LAST", max: 10 },
  ],
  signals: [
    { title: "STATUS", max: 8 },
    { title: "TARGET", max: 32 },
    { title: "EVIDENCE", max: 200, shrink: true },
    { title: "SESS", max: 4, align: "right" },
    { title: "PTS", max: 5, align: "right" },
    { title: "ROUTE", max: 16 },
  ],
  skills: [
    { title: "NAME", max: 28 },
    { title: "SOURCE", max: 9 },
    { title: "SCOPE", max: 24 },
    { title: "NOTE", max: 200, shrink: true },
  ],
  doctor: [
    { title: "SECTION", max: 10 },
    { title: "MESSAGE", max: 200, shrink: true },
  ],
}

/** The status icon for a tone: what each colour means at a glance. */
export const ICONS = {
  ok: "✓",
  fail: "✗",
  warn: "!",
  info: "i",
  dot: "●",
  ring: "○",
  half: "◐",
  quiet: "◌",
  down: "↓",
  copy: "≡",
} as const

function searchText(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((p): p is string => Boolean(p))
    .join(" ")
    .toLowerCase()
}

export function aheadBehind(ahead: number, behind: number): string {
  return `${ahead ? `↑${ahead}` : ""}${behind ? `↓${behind}` : ""}`
}

export function branchLabel(c: Checkout): string {
  if (c.notCloned) return "not cloned"
  if (!c.exists) return "missing"
  if (!c.isGit) return "not git"
  if (c.branch) return c.branch
  return c.oid ? `detached@${c.oid.slice(0, 7)}` : "detached"
}

/**
 * A url: repo with no standing worktree: dim, with no folder; `wh repos sync` clones it. With `pinned`, its
 * mirror has worktrees (listed under it), so the row is a heading for them rather than a repo to clone.
 */
function notClonedItem(c: Checkout, pinned: boolean): Item {
  const hint = pinned
    ? `${c.repo} has no standing worktree here, only the worktrees below it (wh repos sync ${c.repo} adds one)`
    : `not cloned here: wh repos sync ${c.repo}`
  const label = pinned ? "worktrees only" : "not cloned"
  return {
    id: c.id,
    kind: "checkout",
    name: c.label,
    icon: ICONS.ring,
    iconTone: "faint",
    cells: [c.label, label, "", "", "", ""],
    cellTones: ["dim", "faint"],
    tone: "dim",
    search: searchText(c.label, c.repo, c.about, label),
    preview: [
      ["about", c.about || "-"],
      [pinned ? "standing" : "clone", hint],
      ["protect", c.protect.length ? c.protect.join(", ") : "-"],
    ],
    absent: hint,
  }
}

/** A checkout's row; `pinned` (a repo not cloned here that has worktrees) makes its row their heading. */
export function checkoutItem(c: Checkout, pinned = false): Item {
  if (c.notCloned) return notClonedItem(c, pinned)
  const tone: Tone = !c.exists
    ? "fail"
    : c.conflicts > 0 || c.state
      ? "warn"
      : c.changes > 0
        ? "accent"
        : c.isGit
          ? "ok"
          : "dim"
  const icon = !c.exists
    ? ICONS.fail
    : c.conflicts > 0 || c.state
      ? ICONS.warn
      : c.changes > 0
        ? ICONS.dot
        : c.isGit
          ? ICONS.ok
          : ICONS.ring
  const chg = c.changes > 0 ? `${c.changes}${c.conflicts > 0 ? "!" : ""}` : ""
  const parts = [
    c.changes ? `${c.changes} change(s)` : "clean",
    c.untracked ? `${c.untracked} untracked` : "",
    c.conflicts ? `${c.conflicts} conflict(s)` : "",
  ].filter(Boolean)
  const branch = branchLabel(c)
  return {
    id: c.id,
    kind: "checkout",
    name: c.label,
    icon,
    iconTone: tone === "dim" ? "faint" : tone,
    cells: [c.label, branch, aheadBehind(c.ahead, c.behind), chg, c.state ?? "", c.age ?? ""],
    cellTones: [
      c.exists ? "title" : "fail",
      c.branch ? "purple" : "dim",
      "info",
      c.conflicts ? "warn" : "accent",
      "warn",
      "dim",
    ],
    tone,
    search: searchText(c.label, c.repo, c.branch, c.path, c.about, c.state),
    preview: [
      ["path", c.path],
      ["about", c.about || "-"],
      ["branch", branch],
      ["upstream", c.upstream ? `${c.upstream} ${aheadBehind(c.ahead, c.behind) || "(in sync)"}` : "none"],
      ["changes", parts.join(", ")],
      ["protect", c.protect.length ? c.protect.join(", ") : "-"],
      ...(c.records?.length ? [["records", c.records.join(", ")] as [string, string]] : []),
    ],
    dir: c.path,
    pick: c.path,
    ...(c.managed && c.kind === "worktree" ? { removable: c.id } : {}),
  }
}

const KIND_LABEL: Record<string, string> = {
  investigation: "investigation",
  workstream: "workstream",
  recipe: "recipe",
}

export function recordItem(r: DashRecord): Item {
  const tone: Tone = r.dormant
    ? "warn"
    : r.status === "done" || r.status === "archived"
      ? "dim"
      : r.status === "open"
        ? "accent"
        : "info"
  const icon = r.dormant
    ? ICONS.quiet
    : r.status === "done"
      ? ICONS.ok
      : r.status === "archived"
        ? ICONS.ring
        : r.status === "open"
          ? ICONS.dot
          : ICONS.half
  return {
    id: r.dir,
    kind: "record",
    name: r.title,
    icon,
    iconTone: tone === "dim" ? "faint" : tone,
    cells: [
      r.title,
      KIND_LABEL[r.kind] ?? r.kind,
      r.recipe
        ? r.recipe.enabled
          ? r.recipe.schedule
          : `off here (${r.recipe.schedule})`
        : r.dormant
          ? `quiet ${r.idle}d`
          : r.status,
      r.last,
    ],
    cellTones: [
      r.status === "done" || r.status === "archived" ? "dim" : "title",
      r.kind === "workstream" ? "purple" : "info",
      tone === "accent" ? "dim" : tone,
      "dim",
    ],
    tone,
    search: searchText(r.title, r.slug, r.dir, r.status, r.kind, r.summary, r.dormant ? "quiet" : ""),
    preview: [
      ["summary", r.summary || "-"],
      ["next", r.next || "-"],
      ["status", r.dormant ? `${r.status}, quiet for ${r.idle} days` : r.status],
      ...(r.shared === false
        ? [["sharing", "private: only on this machine (wh record share)"] as [string, string]]
        : []),
      ...(r.authors?.length ? [["people", r.authors.join(", ")] as [string, string]] : []),
      ...(r.worktrees?.length
        ? [["worktrees", r.worktrees.map((w) => `wt/${w}`).join(", ")] as [string, string]]
        : []),
      ["folder", r.dir],
    ],
    dir: r.path,
    file: r.main,
    slug: r.slug,
    ...(r.recipe ? { recipe: r.recipe } : {}),
    pick: r.path,
  }
}

export function signalItem(s: Signal): Item {
  const tone: Tone =
    s.status === "ready"
      ? "warn"
      : s.status === "fixed"
        ? "ok"
        : s.status === "consent" || s.status === "reserved"
          ? "info"
          : "dim"
  return {
    id: s.fp,
    kind: "signal",
    name: s.target,
    icon: s.status === "ready" ? ICONS.dot : s.status === "fixed" ? ICONS.ok : ICONS.ring,
    iconTone: tone === "dim" ? "faint" : tone,
    cells: [
      s.status,
      s.target,
      s.evidence,
      String(s.sessions),
      String(Math.round(s.points * 100) / 100),
      s.route,
    ],
    cellTones: [tone, "purple", s.status === "fixed" ? "dim" : undefined, "dim", "dim", "dim"],
    tone,
    search: searchText(s.status, s.category, s.route, s.target, s.evidence, s.suggest),
    preview: [
      ["evidence", s.evidence],
      ["category", `${s.category} · ${s.n} signal(s) · ${s.first.slice(0, 10)} → ${s.last.slice(0, 10)}`],
      ["suggest", s.suggest ?? "-"],
      ...(s.resolution ? [["resolution", s.resolution] as [string, string]] : []),
    ],
  }
}

export function skillItem(s: SkillInfo): Item {
  const bad = s.problems.length > 0
  return {
    id: `${s.scope}:${s.name}`,
    kind: "skill",
    name: s.name,
    icon: bad ? ICONS.warn : ICONS.ok,
    iconTone: bad ? "warn" : "ok",
    cells: [s.name, s.source, s.scope, bad ? s.problems.join("; ") : s.description],
    cellTones: [
      "title",
      s.source === "kernel" ? "info" : s.source === "registry" ? "purple" : "accent",
      "dim",
      bad ? "warn" : "dim",
    ],
    tone: bad ? "warn" : "normal",
    search: searchText(s.name, s.source, s.scope, s.description, ...s.problems),
    preview: [
      ["about", s.description || "-"],
      ...(bad ? [["problems", s.problems.join("; ")] as [string, string]] : []),
      ["folder", s.dir || s.where || "-"],
      ...(s.provides.length ? [["provides", s.provides.join(", ")] as [string, string]] : []),
      ...(s.requires.length ? [["requires", s.requires.join(", ")] as [string, string]] : []),
    ],
    // A url: repo's skill with no worktree on disk: shown from the index, read with the command in its folder line.
    ...(s.dir ? { dir: s.dir, file: join(s.dir, "SKILL.md") } : {}),
  }
}

export function checkItem(c: Check): Item {
  const tone: Tone =
    c.state === "fail" ? "fail" : c.state === "warn" ? "warn" : c.state === "ok" ? "ok" : "info"
  return {
    id: `${c.section}/${c.id}`,
    kind: "check",
    name: `${c.section} · ${c.id}`,
    icon: ICONS[c.state],
    iconTone: tone,
    cells: [c.section, c.message],
    cellTones: ["dim", c.state === "ok" ? "dim" : undefined],
    tone,
    search: searchText(c.state, c.section, c.id, c.message, c.fix),
    preview: [
      ["state", c.state],
      ["message", c.message],
      ["fix", c.fix ?? "-"],
      ...(c.auto ? [["--fix", c.auto] as [string, string]] : []),
    ],
  }
}

function registryItems(d: Dashboard): Item[] {
  return (d.registry ?? [])
    .filter((r) => r.state !== "ok")
    .map((r) => ({
      id: `registry:${r.name}`,
      kind: "registry",
      name: r.name,
      icon: ICONS.down,
      iconTone: "warn",
      cells: [r.name, "registry", r.state, r.detail],
      cellTones: ["title", "purple", "warn", "dim"],
      tone: "warn",
      search: searchText(r.name, "registry", r.state, r.detail),
      preview: [
        ["registry", `${r.name} (${r.from}): ${r.state}`],
        ["detail", r.detail || "-"],
      ],
    }))
}

function duplicateItems(d: Dashboard): Item[] {
  return (d.duplicates ?? []).map((x) => {
    const same = x.identical === true
    return {
      id: `duplicate:${x.name}`,
      kind: "duplicate",
      name: x.name,
      icon: ICONS.copy,
      iconTone: same ? "info" : "warn",
      cells: [
        x.name,
        "duplicate",
        `${x.scopes.length} copies`,
        same ? "same content in each" : "copies differ",
      ],
      cellTones: ["title", "dim", "dim", same ? "info" : "warn"],
      tone: same ? "info" : "warn",
      search: searchText(x.name, "duplicate", ...x.scopes),
      preview: [
        [
          "duplicate",
          `${x.name} is installed ${x.scopes.length} times${same ? ", all the same" : ", and they differ"}`,
        ],
        ...x.scopes.map((sc, i): [string, string] => [i ? "" : "copies", sc]),
      ],
    }
  })
}

/** The checkouts the Repos pane lists: every one but the records mount, which has its own pane. */
export function repoCheckouts(d: Dashboard): Checkout[] {
  return (d.checkouts ?? []).filter((c) => c.kind !== "records")
}

/** Repos rows: what is on disk (or should be), and with `allRepos` the url: repos not cloned here too. */
function repoItems(d: Dashboard, opts: Pick<ListOptions, "onlyChanges" | "allRepos">): Item[] {
  const all = repoCheckouts(d)
  const pinned = new Set(all.filter((c) => c.kind === "worktree").map((c) => c.repo))
  return all
    .filter((c) => (opts.allRepos || !c.notCloned) && (!opts.onlyChanges || c.changes > 0))
    .map((c) => checkoutItem(c, pinned.has(c.repo)))
}

/** How many rows the Repos pane has with nothing hidden. */
export function repoTotal(d: Dashboard | null): number {
  return d ? repoCheckouts(d).length : 0
}

export function items(pane: ListPane, d: Dashboard | null, opts: ListOptions): Item[] {
  return uniqueIds(paneItems(pane, d, opts))
}

function paneItems(pane: ListPane, d: Dashboard | null, opts: ListOptions): Item[] {
  if (!d) return []
  if (pane === "repos") return repoItems(d, opts)
  if (pane === "records") return (d.records ?? []).map(recordItem)
  if (pane === "signals") return (d.signals ?? []).map(signalItem)
  if (pane === "skills")
    return [...(d.skills ?? []).map(skillItem), ...registryItems(d), ...duplicateItems(d)]
  return (d.doctor?.checks ?? []).filter((c) => opts.allChecks || c.state !== "ok").map(checkItem)
}

/**
 * The selection and marks follow a row by its id, so two rows with one id (a skill in both ~/.agents/skills and
 * ~/.claude/skills, several doctor findings about one record) sent the selection back to the first of them: moving
 * down stopped there. Later ones get `#2`, `#3`, in list order.
 */
function uniqueIds(list: Item[]): Item[] {
  const seen = new Map<string, number>()
  return list.map((i) => {
    const n = (seen.get(i.id) ?? 0) + 1
    seen.set(i.id, n)
    return n === 1 ? i : { ...i, id: `${i.id}#${n}` }
  })
}

/** Keep items whose text holds every word of the query, case-insensitively. */
export function filterItems(list: Item[], query: string): Item[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter((i) => words.every((w) => i.search.includes(w)))
}

export function emptyText(pane: ListPane, d: Dashboard | null, opts: ListOptions, query: string): string {
  if (!d) return "loading…"
  if (query) return `nothing matches /${query}`
  if (pane === "repos") {
    if (opts.onlyChanges) return "no checkout has changes (d shows all)"
    const all = repoCheckouts(d)
    return all.length && !opts.allRepos && all.every((c) => c.notCloned)
      ? "no repo is cloned here (a shows all repos)"
      : "no checkouts"
  }
  if (pane === "records") return "no records yet: wh record new investigation <slug>"
  if (pane === "signals") return "no improvement signals"
  if (pane === "skills") return "no skills found"
  return d.doctor ? "every check is ok (a shows all)" : "no doctor report yet: press r to run doctor"
}

/** Column widths: each column fits its widest cell up to `max`. The flexible column (`shrink`, else the last) gives
 * up the difference when that is too wide for `total`, and takes spare room up to its `max` when it is narrower, so
 * the table spans the panel. */
export function columnWidths(cols: Column[], rows: string[][], total: number): number[] {
  const widths = cols.map((c, i) =>
    Math.min(c.max, Math.max(width(c.title), ...rows.map((r) => width(r[i] ?? "")))),
  )
  const used = widths.reduce((n, w) => n + w, 0) + Math.max(0, widths.length - 1)
  const marked = cols.findIndex((c) => c.shrink)
  const flex = marked === -1 ? widths.length - 1 : marked
  if (flex < 0) return widths
  const w = widths[flex] ?? 0
  widths[flex] =
    used > total ? Math.max(0, w - (used - total)) : Math.min(cols[flex]?.max ?? w, w + (total - used))
  return widths
}

export function formatRow(cells: string[], cols: Column[], widths: number[]): string {
  return cols.map((c, i) => fit(cells[i] ?? "", widths[i] ?? 0, c.align)).join(" ")
}

/** One list row as coloured segments: the cells fitted to `widths`, each in its own tone. */
export function rowCells(item: Item, cols: Column[], widths: number[]): Line {
  const out: Line = []
  for (const [i, c] of cols.entries()) {
    if (i) out.push({ text: " " })
    out.push({ text: fit(item.cells[i] ?? "", widths[i] ?? 0, c.align), tone: item.cellTones?.[i] })
  }
  return out
}

/** Index of the item to select: the one with `id` if it is still there, else the nearest position. */
export function resolveIndex(list: Item[], id: string | null, fallback: number): number {
  if (!list.length) return -1
  if (id != null) {
    const i = list.findIndex((x) => x.id === id)
    if (i !== -1) return i
  }
  return Math.max(0, Math.min(fallback, list.length - 1))
}

/** First visible row so that `selected` stays on screen, centred when the list scrolls. */
export function windowStart(selected: number, total: number, height: number): number {
  if (total <= height || selected < 0) return 0
  return Math.max(0, Math.min(selected - Math.floor(height / 2), total - height))
}

/** The selected item's details: a label column, then wrapped values. */
export function previewLines(item: Item | undefined, total: number): Line[] {
  if (!item) return []
  const label = Math.min(12, Math.max(...item.preview.map(([l]) => width(l)), 0))
  const out: Line[] = []
  for (const [l, v] of item.preview) {
    const room = Math.max(1, total - label - 2)
    const [first = "", ...rest] = wrap(v, room)
    const tone = v === "-" ? "faint" : l === "fix" || l === "next" ? "accent" : "normal"
    out.push([
      { text: `${fit(l, label)}  `, tone: "dim" },
      { text: first, tone },
    ])
    for (const more of rest) out.push([{ text: " ".repeat(label + 2) }, { text: more, tone }])
  }
  return out
}

export interface HomeCounts {
  dirty: number
  open: number
  quiet: number
  ready: number
  warn: number
  fail: number
}

export function homeCounts(d: Dashboard): HomeCounts {
  return {
    dirty: repoCheckouts(d).filter((c) => c.changes > 0).length,
    open: (d.records ?? []).filter((r) => r.status === "open" && r.kind !== "recipe").length,
    quiet: (d.records ?? []).filter((r) => r.dormant).length,
    ready: (d.signals ?? []).filter((s) => s.status === "ready").length,
    warn: d.doctor?.counts.warn ?? 0,
    fail: d.doctor?.counts.fail ?? 0,
  }
}
