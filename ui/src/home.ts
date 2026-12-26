// The Home pane as data: stat tiles and panels (In short, Open work, Needs attention, Notes), each as coloured
// lines for a given width, and how many lines each panel gets in the height there is. Pure.

import { homeCounts } from "./rows.ts"
import type { Line, Tone } from "./text.ts"
import { spread, truncate, width, wrap } from "./text.ts"
import type { Dashboard } from "./types.ts"

export interface Tile {
  value: string
  label: string
  /** For a narrow tile. */
  short: string
  tone: Tone
}

export interface Panel {
  id: "short" | "work" | "attention" | "notes"
  title: string
  lines: Line[]
  /** Border colour: what the panel's content says overall. */
  tone?: Tone
}

const MANUAL_PLACEHOLDER = /\(to fill in\)|TODO/i

export function tiles(d: Dashboard): Tile[] {
  const c = homeCounts(d)
  const doctor: Tile = !d.doctor
    ? { value: "–", label: "no doctor report", short: "doctor", tone: "faint" }
    : c.fail
      ? {
          value: `✗ ${c.fail}${c.warn ? `  ! ${c.warn}` : ""}`,
          label: "doctor problems",
          short: "doctor",
          tone: "fail",
        }
      : c.warn
        ? { value: `! ${c.warn}`, label: "doctor warnings", short: "doctor", tone: "warn" }
        : { value: "✓", label: "doctor all good", short: "doctor", tone: "ok" }
  return [
    {
      value: String(c.dirty),
      label: "repos with changes",
      short: "changed",
      tone: c.dirty ? "accent" : "faint",
    },
    { value: String(c.open), label: "open records", short: "open", tone: c.open ? "info" : "faint" },
    { value: String(c.quiet), label: "records gone quiet", short: "quiet", tone: c.quiet ? "warn" : "faint" },
    { value: String(c.ready), label: "signals ready", short: "signals", tone: c.ready ? "warn" : "faint" },
    doctor,
  ]
}

/** The tiles as one line, for a screen too small for boxes: full labels if they fit, else short ones. */
export function glanceLine(d: Dashboard, total: number): Line {
  const line = (short: boolean): Line => {
    const out: Line = []
    for (const t of tiles(d)) {
      if (out.length) out.push({ text: "   " })
      out.push(
        { text: t.value, tone: t.tone, bold: true },
        { text: ` ${short ? t.short : t.label}`, tone: "dim" },
      )
    }
    return out
  }
  const full = line(false)
  return width(full.map((s) => s.text).join("")) <= total ? full : line(true)
}

function shortLines(d: Dashboard, w: number): Line[] {
  const inShort = d.manual?.inShort ?? ""
  if (!d.manual?.exists)
    return [[{ text: 'No MANUAL.md yet. Ask your agent to "continue init".', tone: "warn" }]]
  if (!inShort.trim() || MANUAL_PLACEHOLDER.test(inShort))
    return [[{ text: 'MANUAL.md\'s "In short" is still to fill in: press e to edit it.', tone: "warn" }]]
  return inShort.split("\n").flatMap((l) => wrap(l, w).map((x): Line => [{ text: x }]))
}

function workLines(d: Dashboard, w: number): Line[] {
  const open = (d.records ?? [])
    .filter((r) => (r.status === "open" || r.status === "paused") && r.kind !== "recipe")
    .toSorted((a, b) => Number(a.dormant) - Number(b.dormant) || (a.last < b.last ? 1 : -1))
  if (!open.length)
    return [[{ text: "Nothing open. Ask your agent to start an investigation.", tone: "faint" }]]
  const out: Line[] = []
  for (const r of open) {
    const icon: Line = [
      { text: r.kind === "workstream" ? "◆ " : "◇ ", tone: r.kind === "workstream" ? "purple" : "info" },
    ]
    const when: Line = [{ text: r.dormant ? `quiet ${r.idle}d` : r.last, tone: r.dormant ? "warn" : "faint" }]
    const room = Math.max(4, w - 2 - width(when[0]?.text ?? "") - 2)
    out.push(spread([...icon, { text: truncate(r.title, room), tone: "title", bold: true }], when, w))
    const next = r.next || r.summary
    if (next)
      out.push([
        { text: "  ↳ ", tone: "faint" },
        { text: truncate(next, w - 4), tone: "dim" },
      ])
  }
  return out
}

function attentionLines(d: Dashboard, w: number): Line[] {
  if (!d.doctor) return [[{ text: "No doctor report yet: press 6, then r.", tone: "faint" }]]
  const problems = d.doctor.checks
    .filter((x) => x.state === "fail" || x.state === "warn")
    .toSorted((a, b) => (a.state === b.state ? 0 : a.state === "fail" ? -1 : 1))
  if (!problems.length)
    return [
      [
        { text: "✓ ", tone: "ok" },
        { text: "Every check passes.", tone: "dim" },
      ],
    ]
  const out: Line[] = []
  for (const p of problems) {
    const [first = "", ...rest] = wrap(p.message, w - 2)
    out.push([{ text: p.state === "fail" ? "✗ " : "! ", tone: p.state, bold: true }, { text: first }])
    for (const more of rest) out.push([{ text: `  ${more}` }])
    if (p.fix) for (const f of wrap(p.fix, w - 4)) out.push([{ text: `  ↳ ${f}`, tone: "dim" }])
  }
  return out
}

function notesLines(d: Dashboard, w: number): Line[] {
  const notes = d.notes ?? []
  if (!notes.length) return [[{ text: "No notes.", tone: "faint" }]]
  return notes.flatMap((n) =>
    wrap(n, w - 2).map((x, i): Line => [{ text: i ? "  " : "• ", tone: "accent" }, { text: x }]),
  )
}

export function panels(d: Dashboard, innerWidth: number): Record<Panel["id"], Panel> {
  const problems = d.doctor?.counts
  return {
    short: { id: "short", title: "In short", lines: shortLines(d, innerWidth) },
    work: { id: "work", title: "Open work", lines: workLines(d, innerWidth) },
    attention: {
      id: "attention",
      title: "Needs attention",
      lines: attentionLines(d, innerWidth),
      tone: problems?.fail ? "fail" : problems?.warn ? "warn" : undefined,
    },
    notes: { id: "notes", title: "Notes", lines: notesLines(d, innerWidth) },
  }
}

/**
 * Lines per panel, stacked in `height` rows where each panel costs its lines plus two border rows. Every panel first
 * gets up to `minLines`, in order, while they fit (the rest are dropped); then the spare rows go to the panels in
 * order. A panel that gets fewer lines than it has ends in "… more".
 */
export function stack(list: Panel[], height: number, minLines = 2): { panel: Panel; lines: Line[] }[] {
  const alloc: number[] = []
  let left = height
  for (const p of list) {
    const want = Math.min(p.lines.length, minLines)
    if (want + 2 > left) break
    alloc.push(want)
    left -= want + 2
  }
  for (const [i, p] of list.slice(0, alloc.length).entries()) {
    const more = Math.min(left, p.lines.length - (alloc[i] ?? 0))
    alloc[i] = (alloc[i] ?? 0) + more
    left -= more
  }
  return alloc.map((n, i) => {
    const panel = list[i] as Panel
    const lines =
      n < panel.lines.length && n >= 2
        ? [...panel.lines.slice(0, n - 1), [{ text: "… more", tone: "faint" as Tone }]]
        : panel.lines.slice(0, n)
    return { panel, lines }
  })
}
