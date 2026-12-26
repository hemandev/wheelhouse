// Terminal text helpers: display width, truncation with an ellipsis, and coloured segments clipped to a width.

export type Tone =
  "normal" | "dim" | "faint" | "ok" | "info" | "warn" | "fail" | "accent" | "title" | "purple" | "ink"

export type Bg = "selection" | "surface" | "raised" | "accent" | "ok" | "warn" | "fail"

export interface Seg {
  text: string
  tone?: Tone
  /** The selection background (shorthand for bg: "selection"). */
  selected?: boolean
  bg?: Bg
  bold?: boolean
}

export type Line = Seg[]

export function lineWidth(line: Line): number {
  return line.reduce((n, s) => n + width(s.text), 0)
}

/** Clip to `total` columns, then pad with spaces carrying the last segment's background (or `bg`). */
export function padLine(line: Line, total: number, bg?: Bg): Line {
  const clipped = clipLine(line, total)
  const used = lineWidth(clipped)
  if (used >= total) return clipped
  const last = clipped.at(-1)
  return [...clipped, { text: " ".repeat(total - used), selected: last?.selected, bg: bg ?? last?.bg }]
}

/** Left part, then the right part flush with `total` columns; the right part goes first when both do not fit. */
export function spread(left: Line, right: Line, total: number): Line {
  const gap = total - lineWidth(left) - lineWidth(right)
  if (gap >= 1) return [...left, { text: " ".repeat(gap) }, ...right]
  return clipLine(left, total)
}

const segmenter = new Intl.Segmenter()

export function width(s: string): number {
  return Bun.stringWidth(s)
}

function flatten(s: string): string {
  return s.replaceAll(/[\r\n\t]+/g, " ")
}

/** The longest prefix of `s` that fits in `max` columns, without an ellipsis. */
function cut(s: string, max: number): string {
  let out = ""
  let used = 0
  for (const { segment } of segmenter.segment(s)) {
    const w = width(segment)
    if (used + w > max) break
    out += segment
    used += w
  }
  return out
}

/** Cut `s` to at most `max` columns, ending in … when anything was cut. */
export function truncate(s: string, max: number): string {
  const flat = flatten(s)
  if (max <= 0) return ""
  if (width(flat) <= max) return flat
  return `${cut(flat, max - 1)}…`
}

/** Truncate, then pad to exactly `size` columns. */
export function fit(s: string, size: number, align: "left" | "right" = "left"): string {
  const t = truncate(s, size)
  const pad = " ".repeat(Math.max(0, size - width(t)))
  return align === "right" ? pad + t : t + pad
}

/** Clip a line of segments to `max` columns; the last visible segment ends in … when something was cut. */
export function clipLine(line: Line, max: number): Line {
  const flat = line.map((s) => ({ ...s, text: flatten(s.text) }))
  const total = flat.reduce((n, s) => n + width(s.text), 0)
  if (total <= max) return flat
  if (max <= 0) return []
  // Something is cut, so the line ends in … at column `max`.
  const out: Line = []
  let left = max - 1
  for (const seg of flat) {
    const w = width(seg.text)
    if (w <= left) {
      out.push(seg)
      left -= w
      continue
    }
    out.push({ ...seg, text: `${cut(seg.text, left)}…` })
    return out
  }
  return out
}

/** Hard-wrap plain text into lines of at most `max` columns, breaking on spaces where possible. */
export function wrap(text: string, max: number): string[] {
  if (max <= 0) return []
  const out: string[] = []
  // Data from disk can miss a field; a missing value wraps to nothing instead of throwing mid-render.
  for (const para of String(text ?? "").split("\n")) {
    let line = ""
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (width(next) <= max) line = next
      else {
        if (line) out.push(line)
        line = width(word) > max ? truncate(word, max) : word
      }
    }
    out.push(line)
  }
  return out
}

const two = (n: number) => String(n).padStart(2, "0")

export function clock(d: Date): string {
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}
