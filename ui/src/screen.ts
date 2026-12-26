// The screen's layout and content, from the UI state: where the panels go for a terminal size, and every line in
// them as coloured segments. Pure, so layout is testable without a terminal; view.tsx only places boxes and draws
// these lines.

import { skillCount } from "./counts.ts"
import type { Item, ListOptions, ListPane } from "./rows.ts"
import {
  COLUMNS,
  columnWidths,
  emptyText,
  formatRow,
  homeCounts,
  previewLines,
  repoTotal,
  rowCells,
  windowStart,
} from "./rows.ts"
import type { Line, Seg, Tone } from "./text.ts"
import { clipLine, clock, fit, lineWidth, padLine, spread, truncate, width } from "./text.ts"
import type { Dashboard, Pane } from "./types.ts"
import { PANES, PANE_TITLES } from "./types.ts"

export interface ViewState {
  pane: Pane
  data: Dashboard | null
  updated: Date | null
  error: string | null
  status: string
  busy: string
  filter: string
  filtering: boolean
  help: boolean
  pick: boolean
  opts: ListOptions
  /** The filtered items of the current list pane, the selected index in them, and the marked ids. */
  items: Item[]
  selected: number
  marks: string[]
}

// ---- geometry ------------------------------------------------------------------------------------------------

export interface Size {
  w: number
  h: number
}

export interface Geometry {
  cols: number
  rows: number
  /** Too small for borders: plain lines, no details panel, one-line tabs. */
  compact: boolean
  tabRows: number
  /** The area between the tabs and the footer, inside the side margins. */
  body: Size
  /** Side margin of the body. */
  margin: number
  list: Size
  /** Where the details of the selected item go, if there is room. */
  detail: (Size & { side: boolean }) | null
}

/** Inner size of a bordered panel with one column of padding each side. */
export function inner(s: Size): Size {
  return { w: Math.max(1, s.w - 4), h: Math.max(0, s.h - 2) }
}

export function geometry(cols: number, rows: number): Geometry {
  const compact = cols < 60 || rows < 14
  const tabRows = compact ? 1 : 2
  const margin = compact ? 0 : 1
  const body = { w: Math.max(1, cols - 2 * margin), h: Math.max(0, rows - 2 - tabRows) }
  if (compact) return { cols, rows, compact, tabRows, body, margin, list: body, detail: null }
  if (body.w >= 110) {
    const dw = Math.max(36, Math.min(64, Math.floor(body.w * 0.36)))
    return {
      cols,
      rows,
      compact,
      tabRows,
      body,
      margin,
      list: { w: body.w - dw - 1, h: body.h },
      detail: { w: dw, h: body.h, side: true },
    }
  }
  const dh = body.h >= 24 ? 10 : body.h >= 16 ? 8 : 0
  return {
    cols,
    rows,
    compact,
    tabRows,
    body,
    margin,
    list: { w: body.w, h: body.h - dh },
    detail: dh ? { w: body.w, h: dh, side: false } : null,
  }
}

// ---- keys ----------------------------------------------------------------------------------------------------

export type Hint = [key: string, label: string]

/** What the keys do on each pane, for the selected item. */
export const ITEM_KEYS: Record<Pane, Hint[]> = {
  home: [
    ["e", "edit MANUAL.md"],
    ["g", "lazygit"],
    ["s", "shell"],
    ["o", "open folder"],
  ],
  repos: [
    ["⏎", "lazygit"],
    ["e", "edit"],
    ["s", "shell"],
    ["o", "open folder"],
    ["d", "only changes"],
    ["␣", "mark"],
    ["y", "copy paths"],
  ],
  records: [
    ["⏎", "open"],
    ["c", "continue with agent"],
    ["e", "edit"],
    ["s", "shell"],
    ["o", "open folder"],
    ["␣", "mark"],
    ["t", "tidy preselect"],
    ["y", "copy prompt"],
    ["a", "archive"],
    ["p", "park"],
    ["K", "keep 14d"],
    ["E", "recipe on/off here"],
    ["R", "recipe run now"],
  ],
  signals: [["r", "refresh"]],
  skills: [
    ["⏎", "open SKILL.md"],
    ["s", "shell"],
    ["o", "open folder"],
  ],
  doctor: [
    ["r", "rerun doctor"],
    ["a", "show ok checks"],
  ],
}

/** The keys for a pane, with the toggles saying what pressing them shows next. */
export function paneKeys(pane: Pane, opts?: ListOptions): Hint[] {
  const keys = ITEM_KEYS[pane]
  if (pane !== "repos") return keys
  const at = keys.findIndex(([k]) => k === "d") + 1
  return [...keys.slice(0, at), ["a", opts?.allRepos ? "only checkouts" : "all repos"], ...keys.slice(at)]
}

const FOLDER_KEYS = new Set(["⏎", "e", "g", "s", "o", "y"])

const NAV_KEYS: Hint[] = [
  ["tab", "panes"],
  ["/", "filter"],
  ["r", "refresh"],
]

export function chips(hints: Hint[]): Line {
  const out: Line = []
  for (const [k, label] of hints) {
    if (out.length) out.push({ text: "   " })
    out.push({ text: k, tone: "accent", bold: true }, { text: ` ${label}`, tone: "dim" })
  }
  return out
}

/** Chips wrapped onto as many lines as `total` columns need. */
function chipLines(hints: Hint[], total: number): Line[] {
  const out: Line[] = []
  let line: Hint[] = []
  for (const h of hints) {
    if (line.length && lineWidth(chips([...line, h])) > total) {
      out.push(chips(line))
      line = []
    }
    line.push(h)
  }
  if (line.length) out.push(chips(line))
  return out
}

export const HELP: { title: string; keys: Hint[] }[] = [
  {
    title: "Move around",
    keys: [
      ["1-6  tab", "switch pane (shift-tab goes back)"],
      ["↑↓  j k", "move the selection"],
      ["home end", "first, last (also G)"],
      ["pgup pgdn", "a page at a time"],
      ["/", "filter: type, enter keeps it, esc clears it"],
    ],
  },
  {
    title: "Act on the selection",
    keys: [
      ["⏎", "Repos: lazygit · Records: open · Skills: SKILL.md"],
      ["e", "edit: ui.editor, else $VISUAL / $EDITOR (config.local.yaml)"],
      ["g", "lazygit (Repos: that checkout)"],
      ["s", "a shell in its folder"],
      ["o", "its folder in the file manager"],
      ["c", 'Records: start an agent on "continue <slug>"'],
      ["x", "Repos: remove worktrees (to the trash)"],
      ["␣", "mark rows (Repos, Records); batch keys act on all marked"],
      ["t", "Records: mark wh record tidy's suggestions"],
      ["y", "copy an agent prompt (Records) or the folder paths (Repos)"],
      ["a  p  K", "Records: archive · park · keep 14 days"],
    ],
  },
  {
    title: "View",
    keys: [
      ["r", "refresh now (Doctor: rerun doctor)"],
      ["d", "Repos: only checkouts with changes"],
      ["a", "Repos: repos not cloned here too · Doctor: ok checks too"],
      ["?", "this help"],
      ["q  esc", "quit (esc first clears the marks)"],
    ],
  },
]

const HELP_KEY_WIDTH = 11

/** The help window's width: room for its longest line (plus border and padding), within the terminal. */
export function helpWidth(cols: number): number {
  const longest = Math.max(
    ...HELP.flatMap((g) => [width(g.title), ...g.keys.map(([, l]) => HELP_KEY_WIDTH + width(l))]),
  )
  return Math.max(20, Math.min(longest + 6, cols - 4))
}

/** The help window's lines; with fewer than `rows` rows to fill, the blank lines between groups go first. */
export function helpLines(total: number, rows = Number.POSITIVE_INFINITY): Line[] {
  const keyWidth = HELP_KEY_WIDTH
  const out: Line[] = []
  const full = HELP.reduce((n, g) => n + 1 + g.keys.length, HELP.length - 1)
  for (const [i, group] of HELP.entries()) {
    if (i && full <= rows) out.push([])
    out.push([{ text: group.title, tone: "title", bold: true }])
    for (const [k, label] of group.keys)
      out.push([
        { text: fit(k, keyWidth), tone: "accent", bold: true },
        { text: truncate(label, Math.max(1, total - keyWidth)) },
      ])
  }
  return out
}

// ---- chrome --------------------------------------------------------------------------------------------------

export function headerLine(s: ViewState, total: number): Line {
  const ops = s.data?.ops
  const left: Line = [
    { text: " ◆ wheelhouse ", tone: "ink", bg: "accent", bold: true },
    { text: "  " },
    { text: ops?.name ?? "", tone: "title", bold: true },
  ]
  if (ops)
    left.push(
      { text: "  " },
      { text: ` ${ops.mode || "?"} `, tone: "dim", bg: "raised" },
      { text: " " },
      { text: ` kernel ${ops.version || "?"} `, tone: "dim", bg: "raised" },
    )
  if (s.pick) left.push({ text: " " }, { text: " PICK ", tone: "ink", bg: "warn", bold: true })
  const right: Line = s.busy
    ? [
        { text: "◌ ", tone: "warn" },
        { text: `${s.busy} `, tone: "dim" },
      ]
    : s.error
      ? [
          { text: "✗ ", tone: "fail" },
          { text: "refresh failed ", tone: "dim" },
        ]
      : s.updated
        ? [
            { text: "● ", tone: "ok" },
            { text: `updated ${clock(s.updated)} `, tone: "dim" },
          ]
        : [
            { text: "◌ ", tone: "warn" },
            { text: "loading… ", tone: "dim" },
          ]
  // On a narrow terminal the pills go first, then the clock, then the name.
  for (const shown of [left, left.slice(0, 3), left.slice(0, 1)]) {
    const line = spread(shown, right, total)
    if (lineWidth(line) <= total && line.length > shown.length) return line
  }
  return padLine(left.slice(0, 1), total)
}

const badge = (text: string, tone: Tone): Seg[] => [{ text: ` ${text}`, tone, bold: true }]

/** The count badge after a tab's name. */
export function tabBadge(p: Pane, d: Dashboard | null): Seg[] {
  if (!d || p === "home") return []
  const c = homeCounts(d)
  if (p === "repos") return c.dirty ? badge(`●${c.dirty}`, "accent") : []
  if (p === "records") return c.open ? badge(String(c.open), "info") : []
  if (p === "signals") return c.ready ? badge(`●${c.ready}`, "warn") : []
  if (p === "skills") {
    const bad =
      (d.skills ?? []).filter((x) => x.problems.length).length +
      (d.registry ?? []).filter((r) => r.state !== "ok").length
    return bad ? badge(`!${bad}`, "warn") : []
  }
  return [...(c.fail ? badge(`✗${c.fail}`, "fail") : []), ...(c.warn ? badge(`!${c.warn}`, "warn") : [])]
}

/** The tabs, and (unless compact) a rule under them that is bold under the current one. */
export function tabLines(current: Pane, d: Dashboard | null, total: number, compact: boolean): Line[] {
  const full = PANES.map((p, i): Line => [
    { text: ` ${i + 1} `, tone: p === current ? "accent" : "faint", bold: p === current },
    { text: PANE_TITLES[p], tone: p === current ? "title" : "dim", bold: p === current },
    ...tabBadge(p, d),
    { text: "  " },
  ])
  const plain = PANES.map((p, i): Line => [
    { text: ` ${i + 1} `, tone: p === current ? "accent" : "faint", bold: p === current },
    { text: PANE_TITLES[p], tone: p === current ? "title" : "dim", bold: p === current },
    { text: " " },
  ])
  const short = PANES.map((p, i): Line => [
    {
      text: ` ${i + 1}${PANE_TITLES[p].slice(0, 1)} `,
      tone: p === current ? "title" : "dim",
      bold: p === current,
      bg: p === current ? "selection" : undefined,
    },
  ])
  const fits = (tabs: Line[]) => tabs.reduce((n, t) => n + lineWidth(t), 0) <= total
  const tabs = fits(full) ? full : fits(plain) ? plain : short
  const top = clipLine(tabs.flat(), total)
  if (compact || tabs === short) return compact ? [top] : [top, []]
  const rule: Line = []
  for (const [i, t] of tabs.entries()) {
    const w = lineWidth(t) - 2
    const on = PANES[i] === current
    rule.push(
      { text: (on ? "━" : "─").repeat(w), tone: on ? "info" : "faint" },
      { text: "──", tone: "faint" },
    )
  }
  const used = lineWidth(rule)
  if (used < total) rule.push({ text: "─".repeat(total - used), tone: "faint" })
  return [top, rule]
}

export function footerLine(s: ViewState, total: number, withItemKeys: boolean): Line {
  if (s.filtering)
    return spread(
      [
        { text: " / ", tone: "ink", bg: "accent", bold: true },
        { text: ` ${s.filter}` },
        { text: "▏", tone: "accent" },
      ],
      [{ text: "enter keep · esc clear ", tone: "dim" }],
      total,
    )
  if (s.error)
    return clipLine(
      [
        { text: " ✗ ", tone: "ink", bg: "fail", bold: true },
        { text: ` ${s.error}`, tone: "fail" },
      ],
      total,
    )
  if (s.status)
    return clipLine(
      [
        { text: " ● ", tone: "ink", bg: "accent", bold: true },
        { text: ` ${s.status}`, tone: "info" },
      ],
      total,
    )
  const left: Line = [{ text: " " }]
  if (s.filter) left.push({ text: ` /${s.filter} `, tone: "ink", bg: "accent" }, { text: "  " })
  if (s.pick) left.push({ text: "⏎", tone: "warn", bold: true }, { text: " pick   ", tone: "dim" })
  const right = chips([
    ["?", "help"],
    ["q", "quit"],
  ])
  right.push({ text: " " })
  // Drop hints from the end until they fit beside help and quit.
  const hints = withItemKeys ? [...paneKeys(s.pane, s.opts), ...NAV_KEYS] : NAV_KEYS
  for (let n = hints.length; n > 0; n--) {
    const all = [...left, ...chips(hints.slice(0, n))]
    if (lineWidth(all) + lineWidth(right) + 1 <= total) return spread(all, right, total)
  }
  return padLine([...left, ...chips(hints)], total)
}

// ---- list and details ----------------------------------------------------------------------------------------

export function panelTitle(pane: ListPane, s: ViewState): string {
  if (!s.data) return ` ${PANE_TITLES[pane]}  `
  if (pane === "skills") return ` ${PANE_TITLES[pane]} · ${skillCount(s.items)} `
  const all = pane === "repos" ? repoTotal(s.data) : s.items.length
  const count = s.items.length < all ? `${s.items.length} of ${all}` : String(s.items.length)
  // Quick refreshes keep the last git state: say when it was read.
  const at = pane === "repos" && s.data.checkoutsAt ? new Date(s.data.checkoutsAt) : null
  const git = at && !Number.isNaN(at.getTime()) ? ` · git ${clock(at)}` : ""
  return ` ${PANE_TITLES[pane]} · ${count}${git} `
}

/** Where the selection is, for the list panel's bottom edge. */
export function panelFooter(s: ViewState): string {
  const parts = []
  if (s.filter) parts.push(`/${s.filter}`)
  if (s.marks.length) parts.push(`${s.marks.length} marked`)
  if (s.items.length > 1 && s.selected >= 0) parts.push(`${s.selected + 1} of ${s.items.length}`)
  return parts.length ? ` ${parts.join(" · ")} ` : ""
}

/** The list panel's lines: a header strip and the visible rows, each padded to `size.w`. */
export function listLines(s: ViewState, pane: ListPane, size: Size): Line[] {
  const cols = COLUMNS[pane]
  const marked = new Set(s.marks)
  const cellsWidth = Math.max(1, size.w - 4)
  const widths = columnWidths(
    cols,
    s.items.map((i) => i.cells),
    cellsWidth,
  )
  const header: Line = [
    {
      text: `    ${formatRow(
        cols.map((c) => c.title),
        cols,
        widths,
      )}`,
      tone: "faint",
      bold: true,
    },
  ]
  const out: Line[] = [header]
  const rowsRoom = Math.max(0, size.h - 1)
  if (!s.items.length) {
    out.push([], [{ text: `  ${emptyText(pane, s.data, s.opts, s.filter)}`, tone: "dim" }])
  } else {
    const start = windowStart(s.selected, s.items.length, rowsRoom)
    for (const [i, item] of s.items.slice(start, start + rowsRoom).entries()) {
      const on = start + i === s.selected
      const line: Line = [
        { text: on ? "▌" : " ", tone: "info", bold: true },
        { text: marked.has(item.id) ? "◆" : " ", tone: "accent", bold: true },
        { text: item.icon, tone: item.iconTone, bold: true },
        { text: " " },
        ...rowCells(item, cols, widths),
      ]
      out.push(on ? padLine(line, size.w).map((x) => ({ ...x, selected: true })) : line)
    }
  }
  return out.slice(0, size.h).map((l) => padLine(l, size.w))
}

/** The details panel's lines: the item's fields, then what the keys do with it. */
export function detailLines(item: Item | undefined, pane: Pane, size: Size, opts?: ListOptions): Line[] {
  if (!item) return [[{ text: "Nothing selected.", tone: "faint" }]]
  // A row with no folder (a repo not cloned here) has none of the folder keys.
  const usable = paneKeys(pane, opts).filter(([k]) => !item.absent || !FOLDER_KEYS.has(k))
  const hints: Hint[] = [...usable, ...(item.removable ? ([["x", "remove (to the trash)"]] as Hint[]) : [])]
  const keys = chipLines(hints, size.w)
  const fields = previewLines(item, size.w)
  const room = Math.max(0, size.h - (keys.length ? keys.length + 1 : 0))
  const shown =
    fields.length > room && room > 0
      ? [...fields.slice(0, room - 1), [{ text: "…", tone: "faint" as Tone }]]
      : fields.slice(0, room)
  const gap = Math.max(1, size.h - shown.length - keys.length)
  const out: Line[] = [...shown]
  if (keys.length && size.h > shown.length + keys.length) {
    for (let i = 0; i < gap - 1; i++) out.push([])
    out.push([{ text: "─".repeat(size.w), tone: "faint" }], ...keys)
  }
  return out.slice(0, size.h)
}
