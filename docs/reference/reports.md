# Reports

A report is a record that is a page someone will read: an analysis, a design, a decision, an explainer, an
itinerary, a runbook. It is written in MDX (Markdown and JSX), may compute its numbers from its evidence with
checks, and builds to **one self-contained HTML file** that works offline, prints well and can be sent as an
attachment. The `report` skill says how to write one; this page is the reference.

The form follows the question. The shared code is a style layer (`site/style/`) and a few generic primitives;
there are no tiles, status vocabularies or dashboards to fit into. A report needing something else gets its own
component in its folder.

## Layout

```text
records/reports/<YYYY-MM-DD>-<slug>/
├── report.mdx          the report
├── data.ts             optional: the data step
├── components/*.tsx    optional: components made for this report
├── style.css           optional: styles for this report
├── client.ts           optional: browser code (only if the report needs interaction)
├── images/             optional: pictures, inlined into report.html
├── sessions/NN-<author>-<angle>.md
├── evidence/
└── report.html         built
```

Sessions and evidence work as in any record ([records.md](records.md)).

## Front matter

| Key                                            | Meaning                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `title`, `status`, `date`, `author`, `summary` | as for every record                                                                                                            |
| `share`                                        | `false` until the user decides to publish it; only `true` (or missing) reports are on the site                                 |
| `form`                                         | `memo`, `decision`, `narrative`, `explainer`, `census`, `before-after`, `design`, `itinerary` or `free`, or one of the ops repo's report families (below). Shown above the title |
| `aliases`                                      | optional: older addresses of the page (`digests/2026-11-23`, a list or one), which redirect to it on the site                    |
| `record`                                       | optional: the folder of a related record, such as `investigations/2026-11-10-backup-fails`; linked from the report's page      |

## Commands

Exit codes: 0 ok, 1 failed, 2 usage error. A `<slug>` is the report's slug, folder name or path, as for any
record.

| Command                                                              | Does                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wh report new <slug> --title "..." --form <form> [--record <slug>]` | create `records/reports/<today>-<slug>/` with `report.mdx` (shared or private by `records.share_new`, like any record: private in team mode; a few prompts for the form), `sessions/01-<author>-start.md` and `evidence/`. `--record` links the record it belongs to |
| `wh report build <slug> [--check] [--fragment <file>]`               | run the data step, compile and render; write `report.html`. `--check`: also verify links and anchors, write nothing. `--fragment <file>`: write styles, the report and its script without the page, for a host that supplies its own (an artifact host, a wiki)      |
| `wh report check [<slug>...] [--json]`                               | compile each report (every one when none is named), run its data checks and check its links. Fast: diagrams are not drawn, nothing is written. Exit 1 when one does not build. `wh record push` runs it on the reports it is about to publish and holds back any that do not build, saying why |
| `wh report shot <slug> [--out <dir>] [--width 1280] [--dark]`        | build, then full-page PNG screenshots at the given width and at 390 px (and dark versions with `--dark`); prints their paths. Default folder: `.cache/report-shots/<slug>/`. Needs Chrome or Chromium (`CHROME_PATH`)                                                |

`report new` refuses a slug that is not 3-64 lowercase letters, digits and dashes, or that another record
already uses. `report build` prints how many data checks passed, a `warning:` per broken link (an `error:` with
`--check`), and the file written. A self-contained report over 4.5 MB is refused, not written: past that an
artifact host will not show it whole — load data from evidence files instead of inlining them. The built page
stamps the kernel version in `<meta name="generator">` and its footer.

## Report families

An ops repo that writes the same kind of report again and again (a daily digest, a weekly dependency audit)
declares it as a family in `config.yaml`; each report of it is an ordinary report whose `form:` names the family.

```yaml
reports:
  forms:
    - name: digest            # form: digest
      label: Digest
      series: true            # dated: an archive, newest first
    - name: dependency-audit
      label: Dependency audit
      per: repo               # grouped by this front-matter key
      facets: [repo]          # front-matter keys shown as chips
  kit: report-kit             # the repo's own components (the default), imported as "@ops/report"
```

On the site the Reports page has a section per family (its newest entries, then a link to its own index at
`reports/<plural>/`), then the other reports; the home page leads with each family's newest entry. A series
reuses its slug, one folder per date (`reports/2026-11-23-digest/`); `wh record` finds the newest by the slug.

**The ops repo's kit.** `report-kit/index.tsx` (or `reports.kit`) holds components every report of a family
uses: `import { OnCall } from "@ops/report"` (or `"@ops/report/<file>"`). The kit is the ops repo's own code,
bundled with each report; it can import `@wheelhouse/report`, React and the site's packages, like a report can. A
`style.css` in the kit comes with every report that imports `@ops/report`; a data step can live in the kit too, so
each report's `data.ts` is one line: `export { default } from "@ops/report/digest/data"`.

**Builds are cached** in the ops repo's `.cache/report/compiled/` (never under `records/`, a git worktree of its
own), keyed on the report folder, the kit and the kernel's report code, so a site build recompiles only what
changed.

## MDX and primitives

`report.mdx` is MDX 3 with GitHub-flavoured Markdown. It can import from the report folder and from
`@wheelhouse/report`; `data` (the data step's result) is in scope everywhere. Headings get anchor ids. A
` ```mermaid ` fence becomes a diagram (meta: `caption="..."`, `wide`).

| Primitive                             | Purpose                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Figure`                              | any content with a caption stating its claim; `width`: `text`, `wide`, `full`                     |
| `Chart`                               | an Observable Plot chart, rendered to static SVG at build time (with a narrow version for phones) |
| `Diagram`                             | Mermaid source rendered to SVG at build time, in a light and a dark version                       |
| `Callout`                             | a set-apart note: `note`, `tip`, `important`, `warning`                                           |
| `Columns`                             | content side by side, stacking on a phone                                                         |
| `Timeline`, `Timeline.Item`           | things in order, with a time, a title and a tag                                                   |
| `Table`                               | a table from rows of data                                                                         |
| `DataTable`                           | `Table` plus a sticky header and, with JavaScript, `filter` chips, `search`, `sort`, `pageSize`   |
| `Stat`, `StatRow`                     | a headline number with `label`, `delta`, `tone`, `hint`, `href`; a row of 2-5 of them             |
| `Badge`                               | a small pill: `good`, `warn`, `bad`, `info`, `neutral`                                            |
| `Sparkline`                           | a tiny inline SVG line from `values`, with optional `area` and target `band`                      |
| `Breakdown`                           | one stacked bar of `parts` (`label`, `value`, `tone`) with a legend                               |
| `fmt`, `sum`, `mean`, `group`, `Plot` | formatting and data helpers; Observable Plot itself                                               |

Everything renders to static HTML. A `DataTable` is complete without JavaScript; its filters, search, sorting
and "show all" come from a small inlined script, added only to pages that have one. Props and examples: the
skill's `references/authoring.md`. A component is added to the shared primitives only
once several reports really use it; until then it belongs to its report.

## Data step and checks

`data.ts` exports `default function data(ctx)` (it may be `async`). What it returns is `data` in the MDX.

| `ctx.`                                     |                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `dir`                                      | the report folder                                                                                     |
| `readText(path)`, `readJSON(path)`         | read a file relative to the report folder                                                             |
| `readCSV(path, { typed })`                 | rows of a CSV with a header line; numbers, `true`/`false` and empty cells typed unless `typed: false` |
| `eq(actual, expected, label)`              | check a value (deep equality)                                                                         |
| `near(actual, expected, tolerance, label)` | check a number within a tolerance                                                                     |
| `fail(message)`                            | a failed check                                                                                        |

Any failed check fails the build, listing each failure with its label, expected and actual values. The point:
every number the prose states comes from `data` and has a check, so when the evidence changes the build stops
until the prose is looked at again.

## Outputs

- **`report.html`**: the whole report in one file. CSS inlined; images in the folder inlined as data URIs;
  `client.ts` bundled and inlined if present, and no script at all otherwise; no requests to the network when
  opened. Light or dark follows the reader's system. A print stylesheet makes "Save as PDF" clean (light
  colours, no chrome, links spelled out, figures not split across pages).
- **On the site**: the same render inside the site's pages, with the shared stylesheet, the report's sessions
  and evidence, and a link to its `report.html` ([site.md](site.md)).

## Mermaid

Diagrams render at build time in headless Chrome, with the `mermaid` package from `site/node_modules`: Google
Chrome, Chromium or Microsoft Edge in the usual places or on `PATH`, or the browser `CHROME_PATH` names.
`CHROME_PATH=none` turns rendering off. Without a browser a diagram shows its source and a note saying why, and
the build still succeeds. Renders are cached by source in `.cache/report/mermaid/` (in the temp folder outside
an ops repo), so a rebuild that changes no diagram starts no browser. Screenshots (`report shot`) need the
browser too.
