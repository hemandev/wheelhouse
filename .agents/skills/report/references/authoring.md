# Authoring a report

What you need while writing `report.mdx`, `data.ts` and report components. Commands, exit codes, build outputs
and Mermaid setup are in `docs/reference/reports.md`.

## The folder

```text
records/reports/<YYYY-MM-DD>-<slug>/
├── report.mdx          front matter, then Markdown and JSX
├── data.ts             optional: reads evidence, computes, checks; its result is `data` in the MDX
├── components/*.tsx    optional: components made for this report (kebab-case file names)
├── style.css           optional: styles for this report and its components
├── client.ts           optional: browser code, for interaction the reader needs
├── images/             optional: pictures, inlined into report.html
├── sessions/NN-<author>-<angle>.md
├── evidence/           what the report rests on, and the scripts that produced it
└── report.html         built
```

Front matter of `report.mdx`:

```yaml
---
title: The backup disk fills up in early 2028 # the headline
status: open # the user changes it
date: 2026-11-14
author: Sam Rivera
summary: One line under the title.
share: false # true when the user says to publish it
form: census # memo decision narrative explainer census before-after design itinerary free
record: investigations/2026-11-10-backup-fails # optional: the record it belongs to
---
```

## MDX

Markdown with GitHub's extensions (tables, task lists, footnotes, strikethrough), plus:

- **Imports** at the top: `import { Chart, fmt } from "@wheelhouse/report"`, and the report's own components
  as `import Options from "./components/options.tsx"`.
- **Expressions** anywhere in braces: `{fmt.num(data.total)} GB`. `data` is what `data.ts` returned.
- **JSX elements**: `<Callout tone="tip" title="What I would do">...</Callout>`. Markdown inside an element
  goes between blank lines.
- **Comments** are written `{/* ... */}`.
- **Literal `<` and `{`** in prose are written `\<` and `\{`, or inside backticks.
- **Headings** get anchors from their text: `## Options considered` is `#options-considered`.
- An `<aside>` renders as a side note.

Components are React function components that import from `react` and `@wheelhouse/report`; they render once,
at build time, to static HTML. Style them with class names and the report's `style.css`, using the style
layer's colour variables (`var(--accent)`, `var(--muted)`, `var(--border)`, ...) so light, dark and print all
work. `examples/alert-relay-design/components/options.tsx` is a complete one.

## Primitives (`@wheelhouse/report`)

| Import                 | What                                                                             | Props                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `Figure`               | any content, captioned with its claim                                            | `caption` (required), `width`: `text` (default), `wide`, `full`; `id`                                                    |
| `Chart`                | Observable Plot, rendered to SVG at build time, plus a narrow version for phones | `caption`, `options` (Plot options, or `(Plot) => options`), `width`, `alt`                                              |
| `Diagram`              | Mermaid, rendered to SVG at build time in light and dark                         | `code`, `caption`, `width`. A ` ```mermaid caption="..." ` fence does the same; add `wide` to the fence for a wide one   |
| `Callout`              | a note set apart from the text                                                   | `tone`: `note`, `tip`, `important`, `warning`; `title`                                                                   |
| `Columns`              | content side by side, stacked on a phone                                         | `cols`: a number, or a grid template such as `"2fr 1fr"`; `width`                                                        |
| `Timeline`             | things in order: a day, an incident, a project                                   | children: `<Timeline.Item when="09:30" title="..." tag="booked">body</Timeline.Item>`                                    |
| `Table`                | a table from rows of data                                                        | `rows`, `columns` (keys, or `{ key, label, align, format }`), `caption`                                                  |
| `DataTable`            | `Table` for long or mixed rows: sticky header, chip filters, search, sorting     | as `Table`, plus `filter` (column keys), `search`, `sort`, `pageSize`, `id`, `width`                                     |
| `Stat`, `StatRow`      | a headline number; a row of 2-5 of them, two across on a phone                   | `label`, `value`, `delta` (number or `"+3"`), `better`: `up` (default) or `down`, `tone`, `hint`, `href`, children       |
| `Badge`                | a small pill in a sentence or a cell                                             | `tone`: `good`, `warn`, `bad`, `info`, `neutral` (default)                                                               |
| `Sparkline`            | a tiny line, inline in text, a cell or a `Stat`                                  | `values`, `width` (96), `height` (24), `tone`, `area`, `min`, `max`, `band: { from, to }`, `title`                       |
| `Breakdown`            | one stacked bar with a legend: how a whole splits                                | `parts: [{ label, value, tone? }]`, `total`, `caption`, `format`                                                         |
| `fmt`                  | formatting                                                                       | `fmt.num(n, digits)`, `fmt.pct(ratio)`, `fmt.signed(n)`, `fmt.bytes(n)`, `fmt.date(iso, opts?)`, `fmt.duration(minutes)` |
| `sum`, `mean`, `group` | helpers for rows                                                                 | `sum(rows, "gb")`, `group(rows, "dataset")` returns a `Map`                                                              |
| `Plot`                 | Observable Plot itself, for marks                                                | `Plot.barY(...)`, `Plot.lineY(...)`                                                                                      |

A static table reads best as a Markdown table; `Table` is for rows that come from `data`.

Tones mean the same everywhere: `good`, `warn`, `bad`, `info`, `neutral`. Untoned `Breakdown` parts take a
series colour each.

Headline numbers, each with its change and, where it helps, a trend. `better="down"` makes a fall good:

```mdx
<StatRow>
  <Stat label="Packages checked" value={412} delta={12} hint="direct and transitive">
    <Sparkline values={data.checkedByWeek} area title="Packages checked, last 8 weeks" />
  </Stat>
  <Stat label="Need a change" value={4} delta={-3} better="down" tone="warn" hint="was 7 last week" />
  <Stat label="Critical" value={1} tone="bad" href="#all-findings" />
</StatRow>
```

How a whole splits, and pills and a trend inline:

```mdx
<Breakdown
  caption={
    <>
      <strong>Most findings are low priority;</strong> one in seven needs a fix this week.
    </>
  }
  parts={[
    { label: "P1", value: 3, tone: "bad" },
    { label: "P2", value: 8, tone: "warn" },
    { label: "P3", value: 11, tone: "neutral" },
  ]}
/>

The one that matters is <Badge tone="bad">P1</Badge> `http-client` <Sparkline values={[3, 5, 4, 7]} tone="bad" />.
```

A long table the reader filters and sorts. Every row is in the HTML; without JavaScript the whole table shows,
and print always shows every row. A `format`ted column still sorts by its raw value:

```mdx
<DataTable
  id="all-findings"
  rows={data.findings}
  filter={["priority", "kind"]}
  search
  sort
  pageSize={25}
  caption="Every package with a finding, worst first."
  columns={[
    { key: "package", label: "Package", format: (v) => <code>{v}</code> },
    {
      key: "priority",
      label: "Priority",
      format: (v) => <Badge tone={v === "P1" ? "bad" : "warn"}>{v}</Badge>,
    },
    { key: "dependents", label: "Dependents", align: "right" },
    { key: "trend", label: "Last 10 weeks", format: (v) => <Sparkline values={v} width={72} height={18} /> },
  ]}
/>
```

A chart, its caption stating the claim:

```mdx
<Chart
  caption={
    <>
      <strong>Photos and VM images are almost all of the growth;</strong> the rest is flat.
    </>
  }
  options={(Plot) => ({
    height: 300,
    y: { label: "GB", grid: true },
    color: { legend: true },
    marks: [Plot.areaY(data.long, { x: "date", y: "gb", fill: "dataset" }), Plot.ruleY([0])],
  })}
/>
```

A diagram:

````mdx
```mermaid caption="Every source posts to relay; relay is the only thing that talks to ntfy."
flowchart TB
  backup[Nightly backup] -->|webhook| relay
  relay --> ntfy[ntfy server] --> phone([Phone])
```
````

Top-to-bottom flowcharts stay readable in the text column; a wide diagram scrolls sideways. Without Chrome a
diagram builds as its source with a note.

## data.ts and checks

```ts
import type { DataContext } from "@wheelhouse/report"

export default function data(ctx: DataContext) {
  const rows = ctx.readCSV("evidence/backups.csv")
  const disk = ctx.readJSON<{ usable_gb: number }>("evidence/disk.json")
  const total = rows.filter((r) => r.week === "2026-11-09").reduce((a, r) => a + Number(r.gb), 0)

  ctx.eq(Math.round(total), 2094, "GB stored in the latest snapshot")
  ctx.near(total / disk.usable_gb, 0.58, 0.005, "share of the disk used")
  return { total, usable: disk.usable_gb }
}
```

- Paths are relative to the report folder. `readCSV` types numbers, `true`/`false` and empty cells (`null`)
  unless given `{ typed: false }`. The function may be `async`.
- Write one check per number the prose states, labelled with what the prose calls it. `ctx.eq` compares deeply,
  `ctx.near` within a tolerance, `ctx.fail(message)` fails outright. The build lists every failed check.
- When the evidence changes and a check fails, re-read the sentences that use the number, then update the prose
  and the expected value together.
- `data.ts` imports files in its own folder and `@wheelhouse/report`.

## Interaction

The report is complete without JavaScript. When the reader needs interaction (a checklist that keeps its ticks
on a phone, a map that pans), write it in `client.ts`: it is bundled and inlined into `report.html` and runs as
a module after the page. `examples/lisbon-weekend/client.ts` is one. A long table to filter or sort needs no
`client.ts`: use `DataTable`.

## Changing the shared layer or this skill

- A component joins the shared primitives (`site/src/report/primitives.tsx`) once several reports use it, as
  a generic piece with no vocabulary of its own; until then it stays in its report's folder.
- Edits to this skill (`SKILL.md`, `references/`) follow the `writing-for-agents` skill: its rules for the
  description, step completion criteria, leading words and pruning.
