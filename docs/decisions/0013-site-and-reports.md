# 13. A Bun + React site, and reports shaped by the question

Date: 2026-11-14 · Status: accepted

- **Site**: `site/` (its own `package.json`, like `ui/`) renders shared records to static HTML with React on
  the server, plus small client islands for search and filters. The output is one folder with relative links:
  it works on GitHub Pages, any static host or from disk. `wh site serve` previews locally, private records
  included on request. `init` asks whether to publish and where; `wh site setup` writes the deploy workflow.
- **Reports** are a record kind (`records/reports/<date>-<slug>/report.mdx`) and can be anything: an
  analysis, a design, an itinerary. Prose first (MDX); a small style layer and a few generic primitives
  (figure with caption, callout, chart, diagram, timeline) are shared; anything else is written for that
  report. Numbers come from an optional `data.ts` whose checks fail the build when the evidence disagrees.
  `wh report build` renders one self-contained HTML file; the site renders the same report in its chrome.
- **The `report` skill** works from the ask: capture it verbatim, choose a form from the question, get the
  outline approved, build, then a critique pass by a fresh agent on screenshots before showing the user.

## Why

- Jekyll ties publishing to GitHub's build and to Liquid; Bun is already the runtime and React gives one
  component model for pages and reports.
- A fixed component kit made every report look like the same dashboard and squeezed out what was asked. The
  form now follows the question, and shared code is limited to what every document needs.

## Consequences

- `site/` ships into ops repos as kernel files, so upgrades improve everyone's site; `site:` in `config.yaml`
  holds the per-repo settings.
- Building needs `bun install` in `site/` once (asked on first use, like `wh ui`). Diagrams render at build
  time when Chrome is available, and fall back to their source otherwise.
