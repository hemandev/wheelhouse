// The few generic primitives a report can import from "@wheelhouse/report". They carry no vocabulary of their own
// (no domain statuses or dashboards): a report's shape comes from its question. Everything renders to static HTML
// at build time, charts and diagrams included, so a report reads fine without JavaScript; DataTable's filters
// and sorting are added in the browser by enhance.ts, on top of a table that is complete without them.

import * as Plot from "@observablehq/plot"
import { parseHTML } from "linkedom"
import { Children } from "react"
import type { CSSProperties, ReactNode } from "react"
import { getState, hashText } from "./state.ts"

export { Plot }
export type { DataContext, Row } from "./data.ts"

// ---------------------------------------------------------------------------------------------------- Figure

export interface FigureProps {
  // The claim this figure proves, in a sentence. Not a label.
  caption: ReactNode
  children?: ReactNode
  id?: string
  // How wide: the text column (default), wider than the text, or the full page.
  width?: "text" | "wide" | "full"
  className?: string
}

export function Figure({ caption, children, id, width = "text", className }: FigureProps) {
  const cls = ["wh-figure", width !== "text" ? `wh-${width}` : "", className ?? ""].filter(Boolean).join(" ")
  return (
    <figure className={cls} id={id}>
      <div className="wh-figure-body">{children}</div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  )
}

// ---------------------------------------------------------------------------------------------------- Callout

export interface CalloutProps {
  tone?: "note" | "tip" | "important" | "warning"
  title?: ReactNode
  children?: ReactNode
}

export function Callout({ tone = "note", title, children }: CalloutProps) {
  return (
    <aside className={`wh-callout wh-${tone}`} role="note">
      {title ? <p className="wh-callout-title">{title}</p> : null}
      <div className="wh-callout-body">{children}</div>
    </aside>
  )
}

// ---------------------------------------------------------------------------------------------------- Columns

export interface ColumnsProps {
  children?: ReactNode
  // A number of equal columns, or a CSS grid-template-columns value such as "2fr 1fr".
  cols?: number | string
  width?: "text" | "wide" | "full"
}

export function Columns({ children, cols = 2, width = "text" }: ColumnsProps) {
  const template = typeof cols === "number" ? `repeat(${cols}, minmax(0, 1fr))` : cols
  return (
    <div
      className={["wh-columns", width !== "text" ? `wh-${width}` : ""].filter(Boolean).join(" ")}
      style={{ gridTemplateColumns: template }}
    >
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------- Timeline

export interface TimelineItemProps {
  // When it happens: a time, a date, a day, a phase.
  when: ReactNode
  title?: ReactNode
  // A short marker such as "booked" or "decision".
  tag?: ReactNode
  children?: ReactNode
}

function TimelineItem({ when, title, tag, children }: TimelineItemProps) {
  return (
    <li className="wh-timeline-item">
      <div className="wh-timeline-when">{when}</div>
      <div className="wh-timeline-content">
        {title || tag ? (
          <p className="wh-timeline-title">
            {title}
            {tag ? <span className="wh-tag">{tag}</span> : null}
          </p>
        ) : null}
        {children ? <div className="wh-timeline-body">{children}</div> : null}
      </div>
    </li>
  )
}

export function Timeline({ children, title }: { children?: ReactNode; title?: ReactNode }) {
  return (
    <div className="wh-timeline">
      {title ? <p className="wh-timeline-heading">{title}</p> : null}
      <ol>{children}</ol>
    </div>
  )
}
Timeline.Item = TimelineItem

// ---------------------------------------------------------------------------------------------------- Chart

export type PlotOptions = Plot.PlotOptions

export interface ChartProps {
  // The claim the chart proves.
  caption: ReactNode
  // Observable Plot options, or a function of Plot that returns them.
  options: PlotOptions | ((plot: typeof Plot) => PlotOptions)
  id?: string
  width?: "text" | "wide" | "full"
  // Short text alternative for screen readers; defaults to the caption when it is a string.
  alt?: string
}

const CHART_WIDTH = { text: 680, wide: 960, full: 1200 }

export function renderPlot(options: PlotOptions, width = 680, alt = ""): string {
  const { document } = parseHTML("<!doctype html><html><body></body></html>")
  const el = Plot.plot({
    width,
    ariaLabel: alt || undefined,
    ...options,
    document: document as unknown as Document,
  }) as unknown as { outerHTML: string }
  return el.outerHTML
}

export function Chart({ caption, options, id, width = "text", alt }: ChartProps) {
  const opts = typeof options === "function" ? options(Plot) : options
  const label = alt ?? (typeof caption === "string" ? caption : "")
  const svg = renderPlot(opts, CHART_WIDTH[width], label)
  // A second, narrow rendering for phones: Plot picks ticks and labels for the width, so text stays readable.
  const narrow = opts.width
    ? ""
    : renderPlot({ ...opts, height: opts.height ? Math.round(opts.height * 0.9) : undefined }, 380, label)
  return (
    <Figure caption={caption} id={id} width={width} className="wh-chart">
      {/* oxlint-disable-next-line react/no-danger -- Plot's SVG, built from the report's own data */}
      <div
        className={narrow ? "wh-chart-svg wh-chart-wide" : "wh-chart-svg"}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {narrow ? (
        // oxlint-disable-next-line react/no-danger -- Plot's SVG, built from the report's own data
        <div
          className="wh-chart-svg wh-chart-narrow"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: narrow }}
        />
      ) : null}
    </Figure>
  )
}

// ---------------------------------------------------------------------------------------------------- Diagram

export interface DiagramProps {
  // Mermaid source.
  code: string
  caption?: ReactNode
  id?: string
  width?: "text" | "wide" | "full"
}

// Mermaid sizes its SVG to the container. A wide diagram in a narrow column would shrink its text to nothing, so
// give it a minimum width (60% of its natural size); the frame scrolls sideways instead.
function readable(svg: string): string {
  const w = Number(svg.match(/viewBox="[\d.-]+ [\d.-]+ ([\d.]+) [\d.]+"/)?.[1])
  if (!w) return svg
  return svg.replace(
    /<svg\b([^>]*?)style="([^"]*)"/,
    (_m, attrs: string, style: string) => `<svg${attrs}style="${style}; min-width: ${Math.round(w * 0.6)}px"`,
  )
}

export function Diagram({ code, caption, id, width = "text" }: DiagramProps) {
  const state = getState()
  const source = code.trim()
  const key = hashText(source)
  const done = state.diagrams.get(key)
  if (!done) state.needed.set(key, source)
  let body: ReactNode
  if (done?.light && done.dark) {
    const light = readable(done.light)
    const dark = readable(done.dark)
    body = (
      <>
        {/* oxlint-disable-next-line react/no-danger -- Mermaid's SVG, rendered at build time */}
        <div className="wh-diagram-svg wh-only-light" dangerouslySetInnerHTML={{ __html: light }} />
        {/* oxlint-disable-next-line react/no-danger -- Mermaid's SVG, rendered at build time */}
        <div className="wh-diagram-svg wh-only-dark" dangerouslySetInnerHTML={{ __html: dark }} />
      </>
    )
  } else {
    const why = done?.error
      ? `The diagram did not render: ${done.error}`
      : state.canRenderDiagrams
        ? "Diagram pending."
        : "Diagram source: Chrome was not found when this was built, so the diagram is shown as text."
    body = (
      <div className="wh-diagram-source">
        <pre>
          <code className="language-mermaid">{source}</code>
        </pre>
        <p className="wh-note">{why}</p>
      </div>
    )
  }
  return (
    <Figure caption={caption ?? ""} id={id} width={width} className="wh-diagram">
      {body}
    </Figure>
  )
}

// ---------------------------------------------------------------------------------------------------- Tones

export type Tone = "good" | "warn" | "bad" | "info" | "neutral"

const toneClass = (tone: Tone | undefined) => (tone ? `wh-tone-${tone}` : "")
const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ")

// ---------------------------------------------------------------------------------------------------- Table

export type Cell = string | number | boolean | null | undefined
export interface Column<R> {
  key: keyof R & string
  label?: ReactNode
  align?: "left" | "right" | "center"
  format?: (value: R[keyof R], row: R) => ReactNode
}

export interface TableProps<R> {
  rows: R[]
  columns?: (Column<R> | (keyof R & string))[]
  caption?: ReactNode
}

function tableColumns<R extends Record<string, unknown>>(
  rows: R[],
  columns: (Column<R> | (keyof R & string))[] | undefined,
): (Column<R> & { align: "left" | "right" | "center" })[] {
  return (columns ?? (Object.keys(rows[0] ?? {}) as (keyof R & string)[]))
    .map((c) => (typeof c === "string" ? { key: c } : c))
    .map((c) => ({
      ...c,
      align: c.align ?? (rows.length && rows.every((r) => typeof r[c.key] === "number") ? "right" : "left"),
    }))
}

const alignClass = (align: string) =>
  align === "right" ? "wh-num" : align === "center" ? "wh-center" : undefined

export function Table<R extends Record<string, unknown>>({ rows, columns, caption }: TableProps<R>) {
  const cols = tableColumns(rows, columns)
  const table = (
    <div className="wh-table">
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={alignClass(c.align)} style={{ textAlign: c.align }}>
                {c.label ?? c.key}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- rows have no identity of their own
            <tr key={i}>
              {cols.map((c) => (
                <td key={c.key} className={alignClass(c.align)} style={{ textAlign: c.align }}>
                  {c.format ? c.format(r[c.key], r) : (r[c.key] as Cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
  return caption ? <Figure caption={caption}>{table}</Figure> : table
}

// ---------------------------------------------------------------------------------------------------- DataTable

export interface DataTableProps<R> extends TableProps<R> {
  // Column keys whose distinct values become filter chips above the table.
  filter?: (keyof R & string)[]
  // A search box that narrows the rows by their text.
  search?: boolean
  // Headers sort the rows when clicked.
  sort?: boolean
  // Rows past this many stay hidden until the reader asks for all of them.
  pageSize?: number
  id?: string
  width?: "text" | "wide" | "full"
}

// A column key as a data-* attribute name: lowercase letters, digits and dashes.
export const dataKey = (key: string) =>
  key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "") || "col"

const plain = (v: unknown) => (v == null ? "" : typeof v === "object" ? "" : String(v))

// The full table, rendered on the server. Filters, search, sorting and paging are added in the browser by
// ENHANCE_JS (enhance.ts), reading the data attributes set here; without JavaScript every row shows.
export function DataTable<R extends Record<string, unknown>>({
  rows,
  columns,
  caption,
  filter,
  search,
  sort,
  pageSize,
  id,
  width = "text",
}: DataTableProps<R>) {
  const cols = tableColumns(rows, columns)
  const filters = (filter ?? []).map((k) => dataKey(k))
  const attrs: Record<string, string> = { "data-wh-table": "" }
  if (filters.length) attrs["data-wh-filter"] = filters.join(" ")
  if (search) attrs["data-wh-search"] = ""
  if (sort) attrs["data-wh-sort"] = ""
  if (pageSize && pageSize > 0) attrs["data-wh-page-size"] = String(Math.floor(pageSize))
  const table = (
    <div className={cx("wh-datatable", !caption && width !== "text" && `wh-${width}`)}>
      <div className="wh-table wh-dt-scroll">
        <table id={id} {...attrs}>
          <thead>
            <tr>
              {cols.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  data-wh-key={dataKey(c.key)}
                  className={alignClass(c.align)}
                  style={{ textAlign: c.align }}
                >
                  {c.label ?? c.key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const data: Record<string, string> = {}
              for (const k of filter ?? []) data[`data-${dataKey(k)}`] = plain(r[k])
              return (
                // oxlint-disable-next-line react/no-array-index-key -- rows have no identity of their own
                <tr key={i} {...data}>
                  {cols.map((c) => {
                    const raw = r[c.key]
                    const value = c.format && plain(raw) !== "" ? { "data-wh-value": plain(raw) } : {}
                    return (
                      <td
                        key={c.key}
                        className={alignClass(c.align)}
                        style={{ textAlign: c.align }}
                        {...value}
                      >
                        {c.format ? c.format(raw, r) : (raw as Cell)}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
  return caption ? (
    <Figure caption={caption} width={width}>
      {table}
    </Figure>
  ) : (
    table
  )
}

// ---------------------------------------------------------------------------------------------------- Badge

export function Badge({ tone = "neutral", children }: { tone?: Tone; children?: ReactNode }) {
  return <span className={cx("wh-badge", toneClass(tone))}>{children}</span>
}

// ---------------------------------------------------------------------------------------------------- Stat

export interface StatProps {
  label: ReactNode
  value: ReactNode
  // The change since the last time: a number (shown with its sign) or text such as "+3 this week".
  delta?: number | string
  // Which way is better for this number; a delta that way is good, the other way bad. Default "up".
  better?: "up" | "down"
  tone?: Tone
  // A small line under the number: a comparison, a unit, where it comes from.
  hint?: ReactNode
  href?: string
  // Anything under the number, such as a Sparkline.
  children?: ReactNode
}

function deltaOf(delta: number | string, better: "up" | "down") {
  let dir: "up" | "down" | "flat"
  let text: string
  if (typeof delta === "number") {
    dir = delta > 0 ? "up" : delta < 0 ? "down" : "flat"
    text = fmt.signed(delta, 2)
  } else {
    const t = delta.trim()
    dir = t.startsWith("+") ? "up" : t.startsWith("-") || t.startsWith("−") ? "down" : "flat"
    text = t.replace(/^-/, "−")
  }
  const tone = dir === "flat" ? "neutral" : dir === better ? "good" : "bad"
  return { dir, text, tone }
}

export function Stat({ label, value, delta, better = "up", tone, hint, href, children }: StatProps) {
  const d = delta == null || delta === "" ? undefined : deltaOf(delta, better)
  const shown = typeof value === "number" ? fmt.num(value, 2) : value
  const inner = (
    <>
      <span className="wh-stat-label">{label}</span>
      <span className="wh-stat-line">
        <span className="wh-stat-value">{shown}</span>
        {d ? (
          <span className={cx("wh-stat-delta", `wh-${d.dir}`, `wh-tone-${d.tone}`)}>
            {d.dir === "flat" ? null : (
              <span className="wh-stat-arrow" aria-hidden="true">
                {d.dir === "up" ? "▲" : "▼"}
              </span>
            )}
            {d.text}
          </span>
        ) : null}
      </span>
      {hint ? <span className="wh-stat-hint">{hint}</span> : null}
      {children ? <span className="wh-stat-extra">{children}</span> : null}
    </>
  )
  const cls = cx("wh-stat", toneClass(tone), href && "wh-stat-link")
  return href ? (
    <a className={cls} href={href}>
      {inner}
    </a>
  ) : (
    <div className={cls}>{inner}</div>
  )
}

export function StatRow({
  children,
  width = "text",
}: {
  children?: ReactNode
  width?: "text" | "wide" | "full"
}) {
  const n = Math.max(1, Math.min(5, Children.toArray(children).length))
  return (
    <div
      className={cx("wh-stat-row", width !== "text" && `wh-${width}`)}
      style={{ "--wh-stat-cols": n } as CSSProperties}
    >
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------- Sparkline

export interface SparklineProps {
  values: number[]
  width?: number
  height?: number
  tone?: Tone
  // Fill the area under the line.
  area?: boolean
  min?: number
  max?: number
  // A shaded band, such as the target range.
  band?: { from: number; to: number }
  // What the line shows, for screen readers and as a tooltip.
  title?: string
}

const r2 = (n: number) => Math.round(n * 100) / 100

export function Sparkline({
  values,
  width = 96,
  height = 24,
  tone = "info",
  area,
  min,
  max,
  band,
  title,
}: SparklineProps) {
  const vs = values.filter((v) => Number.isFinite(v))
  const pad = 2
  const lo = min ?? Math.min(...vs, ...(band ? [band.from, band.to] : []))
  const hi = max ?? Math.max(...vs, ...(band ? [band.from, band.to] : []))
  const span = hi - lo
  const x = (i: number) => r2(vs.length > 1 ? pad + (i / (vs.length - 1)) * (width - 2 * pad) : width / 2)
  const y = (v: number) =>
    r2(
      span > 0
        ? height - pad - ((Math.min(hi, Math.max(lo, v)) - lo) / span) * (height - 2 * pad)
        : height / 2,
    )
  const points = vs.map((v, i) => [x(i), y(v)] as const)
  const line = points.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py}`).join(" ")
  const last = points.at(-1)
  const label =
    title ?? (vs.length ? `From ${fmt.num(vs[0] ?? 0, 2)} to ${fmt.num(vs.at(-1) ?? 0, 2)}` : "No data")
  let bandRect: ReactNode = null
  if (band && span > 0) {
    const top = y(Math.max(band.from, band.to))
    const bottom = y(Math.min(band.from, band.to))
    bandRect = (
      <rect className="wh-spark-band" x={0} y={top} width={width} height={r2(Math.max(1, bottom - top))} />
    )
  }
  return (
    <svg
      className={cx("wh-sparkline", toneClass(tone))}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      {bandRect}
      {area && points.length > 1 ? (
        <path
          className="wh-spark-area"
          d={`${line} L${points.at(-1)?.[0]} ${height} L${points[0]?.[0]} ${height} Z`}
        />
      ) : null}
      {points.length > 1 ? <path className="wh-spark-line" d={line} /> : null}
      {last ? <circle className="wh-spark-dot" cx={last[0]} cy={last[1]} r={2} /> : null}
    </svg>
  )
}

// ---------------------------------------------------------------------------------------------------- Breakdown

export interface BreakdownPart {
  label: string
  value: number
  tone?: Tone
}

export interface BreakdownProps {
  parts: BreakdownPart[]
  // What the bar stands for; defaults to the sum of the parts. A larger total leaves the rest of the bar empty.
  total?: number
  caption?: ReactNode
  format?: (value: number) => string
}

const partClass = (p: BreakdownPart, i: number) => (p.tone ? toneClass(p.tone) : `wh-series-${i % 6}`)

export function Breakdown({ parts, total, caption, format = (n) => fmt.num(n, 2) }: BreakdownProps) {
  const sumOf = parts.reduce((a, p) => a + Math.max(0, p.value), 0)
  const whole = Math.max(total ?? sumOf, sumOf)
  const pct = (v: number) => (whole > 0 ? (Math.max(0, v) / whole) * 100 : 0)
  const label = parts.map((p) => `${p.label}: ${format(p.value)} (${fmt.pct(pct(p.value) / 100)})`).join(", ")
  const body = (
    <div className="wh-breakdown">
      <div className="wh-breakdown-bar" role="img" aria-label={label}>
        {parts.map((p, i) =>
          p.value > 0 ? (
            <span
              key={`${i}-${p.label}`}
              className={cx("wh-breakdown-part", partClass(p, i))}
              style={{ width: `${r2(pct(p.value))}%` }}
              title={`${p.label}: ${format(p.value)}`}
            >
              {pct(p.value) >= 8 ? format(p.value) : null}
            </span>
          ) : null,
        )}
      </div>
      <ul className="wh-breakdown-legend" aria-hidden="true">
        {parts.map((p, i) => (
          <li key={`${i}-${p.label}`} className={partClass(p, i)}>
            <span className="wh-breakdown-swatch" />
            <span className="wh-breakdown-label">{p.label}</span>
            <span className="wh-breakdown-value">{format(p.value)}</span>
            <span className="wh-breakdown-pct">{fmt.pct(pct(p.value) / 100)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
  return caption ? (
    <Figure caption={caption} className="wh-breakdown-figure">
      {body}
    </Figure>
  ) : (
    body
  )
}

// ---------------------------------------------------------------------------------------------------- Data helpers

const nf = (digits: number) =>
  new Intl.NumberFormat("en", { maximumFractionDigits: digits, minimumFractionDigits: 0 })

export const fmt = {
  num: (n: number, digits = 0) => nf(digits).format(n),
  pct: (ratio: number, digits = 0) => `${nf(digits).format(ratio * 100)}%`,
  signed: (n: number, digits = 0) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${nf(digits).format(Math.abs(n))}`,
  bytes: (n: number, digits = 1) => {
    const units = ["B", "KB", "MB", "GB", "TB", "PB"]
    let v = n
    let u = 0
    while (Math.abs(v) >= 1024 && u < units.length - 1) {
      v /= 1024
      u++
    }
    return `${nf(u === 0 ? 0 : digits).format(v)} ${units[u]}`
  },
  date: (iso: string, opts?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", {
      ...(opts ?? { day: "numeric", month: "short", year: "numeric" }),
      timeZone: "UTC",
    }).format(new Date(iso)),
  duration: (minutes: number) => {
    const h = Math.floor(minutes / 60)
    const m = Math.round(minutes % 60)
    return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`
  },
}

type Key<R> = (keyof R & string) | ((row: R) => number)
const pick = <R,>(key: Key<R>) => (typeof key === "function" ? key : (r: R) => Number(r[key]))

export function sum<R>(rows: R[], key: Key<R>): number {
  const f = pick(key)
  return rows.reduce((a, r) => a + f(r), 0)
}

export function mean<R>(rows: R[], key: Key<R>): number {
  return rows.length ? sum(rows, key) / rows.length : Number.NaN
}

export function group<R>(rows: R[], key: (keyof R & string) | ((row: R) => string)): Map<string, R[]> {
  const f = typeof key === "function" ? key : (r: R) => String(r[key])
  const out = new Map<string, R[]>()
  for (const r of rows) {
    const k = f(r)
    const list = out.get(k) ?? []
    list.push(r)
    out.set(k, list)
  }
  return out
}
