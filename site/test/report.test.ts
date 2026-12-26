import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseHTML } from "linkedom"
import { createElement } from "react"
import type { ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { findChrome } from "../src/chrome.ts"
import {
  buildReport,
  compileReport,
  fragmentHtml,
  FORMS,
  MAX_REPORT,
  ReportError,
} from "../src/report/build.tsx"
import { parseCSV } from "../src/report/data.ts"
import { ENHANCE_JS, needsEnhance } from "../src/report/enhance.ts"
import { newReport } from "../src/report/new.ts"
import { Badge, Breakdown, DataTable, Sparkline, Stat, StatRow } from "../src/report/primitives.tsx"
import { EXAMPLES, makeFixture, NOW } from "./fixture.ts"

const CLI = join(import.meta.dir, "..", "src", "cli.ts")
const CHROME = (() => {
  const saved = process.env.CHROME_PATH
  delete process.env.CHROME_PATH
  const found = findChrome()
  if (saved != null) process.env.CHROME_PATH = saved
  return found
})()
process.env.CHROME_PATH = "none"

let tmp: string
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "wh-report-test-"))
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const read = (p: string) => readFileSync(p, "utf-8")

function copyExample(name: string): string {
  const dir = join(tmp, `${name}-${Math.random().toString(36).slice(2, 8)}`)
  cpSync(join(EXAMPLES, name), dir, { recursive: true, filter: (s) => !s.endsWith("report.html") })
  return dir
}

async function cli(args: string[]) {
  const p = Bun.spawn(["bun", CLI, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CHROME_PATH: "none" },
  })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { code: await p.exited, out, err }
}

describe("examples", () => {
  const names = readdirSync(EXAMPLES).filter((n) => existsSync(join(EXAMPLES, n, "report.mdx")))

  test("there are three, of different forms", () => {
    const forms = names.map((n) => /^form: (.+)$/m.exec(read(join(EXAMPLES, n, "report.mdx")))?.[1])
    expect(names.length).toBe(3)
    expect(new Set(forms).size).toBe(3)
  })

  for (const name of names) {
    test(`${name} builds to one self-contained file with no broken links`, async () => {
      const dir = copyExample(name)
      const r = await buildReport(dir, { now: NOW })
      expect(r.problems).toEqual([])
      expect(r.checks.every((c) => c.ok)).toBe(true)
      const html = read(r.file)
      expect(html).toStartWith("<!doctype html>")
      expect(html).toContain("<style>")
      expect(html).not.toMatch(/<link\b[^>]*stylesheet/)
      expect(html).not.toMatch(/\ssrc="(https?:)?\/\//)
      expect(html).not.toMatch(/<script\b[^>]*\ssrc=/)
      expect(html).toContain("@media print")
    })
  }

  test("a fragment: styles, report and script, no page; the kernel version is stamped", async () => {
    const dir = copyExample("backup-growth")
    const rep = await compileReport(dir)
    const fragment = fragmentHtml(rep, NOW)
    expect(fragment).toContain("<style>")
    expect(fragment).toContain("64 weeks, around February 2028")
    expect(fragment).not.toContain("<!doctype")
    expect(fragment).not.toContain("<html")
    const r = await buildReport(dir, { now: NOW })
    const html = read(r.file)
    // The version comes from the template's package.json, which sits next to site/ in a checkout.
    expect(html).toMatch(/<meta name="generator" content="wheelhouse( \d\.\d\.\d)?">/)
    expect(html).toContain("with wheelhouse")
  })

  test("the analysis states its numbers from data, and a wrong number fails the build", async () => {
    const dir = copyExample("backup-growth")
    const r = await buildReport(dir, { now: NOW })
    expect(r.checks.length).toBeGreaterThanOrEqual(5)
    const html = read(r.file)
    expect(html).toContain("64 weeks, around February 2028")
    expect(html).toContain("<svg")
    const csv = join(dir, "evidence", "backups.csv")
    writeFileSync(csv, read(csv).replace("2026-11-09,photos,952.1", "2026-11-09,photos,1352.1"))
    const err = await buildReport(dir, { now: NOW }).catch((error: unknown) => error)
    expect(err).toBeInstanceOf(ReportError)
    expect((err as Error).message).toContain("data checks failed")
    expect((err as Error).message).toContain("GB stored in the latest snapshot")
  })

  test("the itinerary inlines its image and its client script", async () => {
    const r = await buildReport(copyExample("lisbon-weekend"), { now: NOW })
    const html = read(r.file)
    expect(html).toContain('src="data:image/svg+xml;base64,')
    expect(html).toContain('<script type="module">')
    expect(html).toContain('class="wh-timeline"')
  })

  test("without Chrome, a diagram shows its source and says why", async () => {
    const r = await compileReport(copyExample("alert-relay-design"))
    expect(r.body).toContain("wh-diagram-source")
    expect(r.body).toContain("Chrome was not found")
    expect(r.body).toContain("sequenceDiagram")
    expect(r.css).toContain(".options")
  })

  // Locally only: headless Chrome's sandbox is unreliable on CI runners.
  test.skipIf(!CHROME || Boolean(process.env.CI))(
    "with Chrome, diagrams render to light and dark SVG",
    async () => {
      process.env.CHROME_PATH = CHROME ?? ""
      try {
        const r = await compileReport(copyExample("alert-relay-design"))
        expect(r.body).toContain('class="wh-diagram-svg wh-only-light"')
        expect(r.body).toContain('class="wh-diagram-svg wh-only-dark"')
        expect(r.body).not.toContain("wh-diagram-source")
      } finally {
        process.env.CHROME_PATH = "none"
      }
    },
    60_000,
  )
})

describe("checks", () => {
  test("--check fails on a broken anchor and writes nothing", async () => {
    const dir = join(tmp, "broken")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "report.mdx"),
      "---\ntitle: Broken\n---\n\nSee [nowhere](#no-such-heading) and [file](evidence/missing.csv).\n",
    )
    const r = await cli(["report", "build", dir, "--check"])
    expect(r.code).toBe(1)
    expect(r.err).toContain("broken anchor: #no-such-heading")
    expect(r.err).toContain("missing file: evidence/missing.csv")
    expect(existsSync(join(dir, "report.html"))).toBe(false)
  })

  test("a report that would exceed the cap is refused, not written", async () => {
    const dir = join(tmp, "huge")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "report.mdx"), `---\ntitle: Huge\n---\n\n${"x".repeat(MAX_REPORT + 1)}\n`)
    const err = await buildReport(dir).catch((error: unknown) => error)
    expect(err).toBeInstanceOf(ReportError)
    expect((err as Error).message).toContain("it stays under")
    expect(existsSync(join(dir, "report.html"))).toBe(false)
  })

  test("an MDX error names the file and line", async () => {
    const dir = join(tmp, "bad-mdx")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "report.mdx"), "---\ntitle: Bad\n---\n\nText\n\n<Unclosed>\n")
    const r = await cli(["report", "build", dir])
    expect(r.code).toBe(1)
    expect(r.err).toContain("report.mdx:7")
  })

  test("CSV: quotes, typing, empty cells", () => {
    expect(parseCSV('a,b,c\n1,"x, y",\n2.5,"say ""hi""",true\n')).toEqual([
      { a: 1, b: "x, y", c: null },
      { a: 2.5, b: 'say "hi"', c: true },
    ])
    expect(parseCSV("a\n007\n", false)).toEqual([{ a: "007" }])
  })
})

const render = <P extends object>(c: ComponentType<P>, props: P) =>
  renderToStaticMarkup(createElement(c as ComponentType<object>, props))

// Runs the browser script against a linkedom document, as the page would.
const enhance = (document: unknown) =>
  // oxlint-disable-next-line no-new-func -- the script is a string by design: it is inlined into the page as-is
  (new Function("document", ENHANCE_JS) as (d: unknown) => void)(document)

describe("primitives", () => {
  test("Stat: delta with its sign, tone by which way is better, a link when given href", () => {
    const up = render(Stat, { label: "Checked", value: 412, delta: 12, hint: "direct and transitive" })
    expect(up).toContain('class="wh-stat"')
    expect(up).toContain("412")
    expect(up).toContain('class="wh-stat-delta wh-up wh-tone-good"')
    expect(up).toContain("+12")
    expect(up).toContain("direct and transitive")
    const down = render(Stat, {
      label: "Open",
      value: 4,
      delta: -3,
      better: "down",
      tone: "warn",
      href: "#open",
    })
    expect(down).toStartWith('<a class="wh-stat wh-tone-warn wh-stat-link" href="#open">')
    expect(down).toContain('class="wh-stat-delta wh-down wh-tone-good"')
    expect(down).toContain("−3")
    expect(render(Stat, { label: "x", value: 1, delta: "+1", better: "down" })).toContain("wh-up wh-tone-bad")
    expect(render(Stat, { label: "x", value: 1, delta: 0 })).toContain("wh-flat wh-tone-neutral")
    expect(render(Stat, { label: "x", value: 1 })).not.toContain("wh-stat-delta")
    const row = render(StatRow, {
      children: [1, 2, 3].map((n) => createElement(Stat, { key: n, label: "n", value: n })),
    })
    expect(row).toContain("--wh-stat-cols:3")
    expect(render(StatRow, { width: "wide" })).toContain('class="wh-stat-row wh-wide"')
  })

  test("Badge: a pill with its tone", () => {
    expect(render(Badge, { tone: "bad", children: "P1" })).toBe(
      '<span class="wh-badge wh-tone-bad">P1</span>',
    )
    expect(render(Badge, { children: "x" })).toContain("wh-tone-neutral")
  })

  test("Sparkline: one point per value, scaled into the box, with an optional area and band", () => {
    const svg = render(Sparkline, { values: [0, 5, 10], width: 100, height: 20, title: "Trend" })
    expect(svg).toContain('role="img"')
    expect(svg).toContain('aria-label="Trend"')
    expect(svg).toContain("<title>Trend</title>")
    expect(svg.match(/<path /g)?.length).toBe(1)
    expect(svg).toContain('d="M2 18 L50 10 L98 2"')
    expect(svg).toContain('<circle class="wh-spark-dot" cx="98" cy="2"')
    const full = render(Sparkline, {
      values: [1, 2, 3, 4],
      area: true,
      band: { from: 2, to: 3 },
      min: 0,
      max: 4,
    })
    expect(full.match(/<path /g)?.length).toBe(2)
    expect(full).toContain('class="wh-spark-area"')
    // 24 px high, 2 px padding, 0..4: the band from 2 to 3 is y 7 to 12.
    expect(full).toContain('<rect class="wh-spark-band" x="0" y="7" width="96" height="5"')
    expect(full).toContain('aria-label="From 1 to 4"')
    const flat = render(Sparkline, { values: [3, 3, 3] })
    expect(flat).toContain('d="M2 12 L48 12 L94 12"')
    expect(render(Sparkline, { values: [] })).not.toContain("<path")
  })

  test("Breakdown: widths proportional to the parts, and a label that lists them", () => {
    const html = render(Breakdown, {
      parts: [
        { label: "P1", value: 3, tone: "bad" },
        { label: "P2", value: 8 },
        { label: "P3", value: 11 },
      ],
      caption: "Most are low priority.",
    })
    const widths = [...html.matchAll(/width:([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(widths.length).toBe(3)
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1)
    expect(widths[0]).toBeCloseTo(13.64, 2)
    expect(html).toContain('role="img" aria-label="P1: 3 (14%), P2: 8 (36%), P3: 11 (50%)"')
    expect(html).toContain("wh-breakdown-part wh-tone-bad")
    expect(html).toContain("wh-breakdown-part wh-series-1")
    expect(html).toContain("<figcaption>Most are low priority.</figcaption>")
    const partial = render(Breakdown, { parts: [{ label: "a", value: 1 }], total: 4 })
    expect(partial).toContain("width:25%")
  })

  const rows = [
    { name: "beta", priority: "P2", kind: "advisory", count: 12 },
    { name: "alpha", priority: "P1", kind: "end of life", count: 3 },
    { name: "gamma", priority: "P3", kind: "advisory", count: 40 },
    { name: "delta", priority: "P1", kind: "advisory", count: 7 },
  ]
  const table = () =>
    render(DataTable<(typeof rows)[number]>, {
      rows,
      id: "findings",
      filter: ["priority", "kind"],
      search: true,
      sort: true,
      pageSize: 3,
      columns: [
        "name",
        "priority",
        "kind",
        { key: "count", label: "Count", format: (v: unknown) => `${v} pkgs` },
      ],
    })

  test("DataTable: every row rendered, with the data attributes the enhancer reads", () => {
    const html = table()
    expect(html).toContain(
      '<table id="findings" data-wh-table="" data-wh-filter="priority kind" data-wh-search="" data-wh-sort="" data-wh-page-size="3">',
    )
    expect(html.match(/<tr /g)?.length).toBe(4)
    expect(html).toContain('<tr data-priority="P2" data-kind="advisory">')
    expect(html).toContain('<tr data-priority="P1" data-kind="end of life">')
    expect(html).toContain('data-wh-key="count"')
    expect(html).toContain('data-wh-value="12">12 pkgs</td>')
    expect(html).toContain('class="wh-num"')
    expect(needsEnhance(html)).toBe(true)
    expect(needsEnhance(render(Badge, { children: "x" }))).toBe(false)
  })

  test("the enhancer filters, searches, sorts and pages, and runs once", () => {
    const { document, Event } = parseHTML(`<!doctype html><html><body><main>${table()}</main></body></html>`)
    enhance(document)
    enhance(document)
    const visible = () =>
      [...document.querySelectorAll("tbody tr")]
        .filter((r) => !r.hasAttribute("hidden"))
        .map((r) => r.querySelector("td")?.textContent)
    const click = (el: Element | null) => el?.dispatchEvent(new Event("click"))
    expect(document.querySelectorAll(".wh-dt-controls").length).toBe(1)
    expect(document.querySelectorAll(".wh-dt-sort").length).toBe(4)
    expect(document.querySelector(".wh-dt-count")?.textContent).toBe("3 of 4 rows")
    expect(visible()).toEqual(["beta", "alpha", "gamma"])
    click(document.querySelector(".wh-dt-more"))
    expect(visible().length).toBe(4)

    const chips = [...document.querySelectorAll(".wh-dt-chip")] as Element[]
    expect(chips.map((c) => c.textContent)).toEqual([
      "All",
      "P12",
      "P21",
      "P31",
      "All",
      "advisory3",
      "end of life1",
    ])
    click(chips[1] ?? null)
    expect(visible()).toEqual(["alpha", "delta"])
    expect(chips[1]?.getAttribute("aria-pressed")).toBe("true")
    click(chips[5] ?? null)
    expect(visible()).toEqual(["delta"])
    click(chips[0] ?? null)
    expect(visible()).toEqual(["beta", "gamma", "delta"])
    click(chips[4] ?? null)

    const input = document.querySelector<HTMLInputElement>(".wh-dt-search input")
    const type = (text: string) => {
      if (!input) throw new Error("no search box")
      input.value = text
      input.dispatchEvent(new Event("input"))
    }
    type("GAM")
    expect(visible()).toEqual(["gamma"])
    type("")

    const sorts = [...document.querySelectorAll(".wh-dt-sort")] as Element[]
    click(sorts[3] ?? null)
    expect(visible()).toEqual(["alpha", "delta", "beta", "gamma"])
    expect(document.querySelectorAll("thead th")[3]?.getAttribute("aria-sort")).toBe("ascending")
    click(sorts[3] ?? null)
    expect(visible()).toEqual(["gamma", "beta", "delta", "alpha"])
    click(sorts[0] ?? null)
    expect(visible()).toEqual(["alpha", "beta", "delta", "gamma"])
  })

  test("the enhancer leaves a page without tables alone", () => {
    const { document } = parseHTML("<!doctype html><html><body><p>No tables.</p></body></html>")
    expect(() => enhance(document)).not.toThrow()
    expect(document.body.innerHTML).toBe("<p>No tables.</p>")
    expect(ENHANCE_JS).not.toContain("</script")
  })
})

describe("report new", () => {
  let root: string
  beforeAll(() => {
    root = join(tmp, "ops")
    makeFixture(root)
  })

  test("creates a private report with session 01 and evidence/", async () => {
    const r = await newReport(root, "disk-plan", {
      title: "Disk plan",
      form: "decision",
      record: "investigations/2026-11-10-backup-fails",
      author: "Sam Rivera",
      now: NOW,
    })
    expect(r.dir).toBe(join(root, "records/reports/2026-11-14-disk-plan"))
    const mdx = read(join(r.dir, "report.mdx"))
    expect(mdx).toContain("share: false")
    expect(mdx).toContain("form: decision")
    expect(mdx).toContain("record: investigations/2026-11-10-backup-fails")
    expect(existsSync(join(r.dir, "sessions/01-sam-rivera-start.md"))).toBe(true)
    expect(existsSync(join(r.dir, "evidence/.gitkeep"))).toBe(true)
  })

  test("refuses a bad slug, a taken slug, an unknown form or record", async () => {
    const opts = { title: "T", form: "memo", author: "a", now: NOW }
    await expect(newReport(root, "No Caps", opts)).rejects.toThrow("slug")
    await expect(newReport(root, "backup-fails", opts)).rejects.toThrow("exists")
    await expect(newReport(root, "fine-slug", { ...opts, form: "dashboard" })).rejects.toThrow("--form")
    await expect(newReport(root, "fine-slug", { ...opts, record: "investigations/nope" })).rejects.toThrow(
      "--record",
    )
  })

  test("every form's skeleton builds", async () => {
    for (const form of Object.keys(FORMS)) {
      const r = await newReport(root, `form-${form}`, { title: `A ${form}`, form, author: "a", now: NOW })
      const built = await buildReport(r.dir, { now: NOW })
      expect(built.problems).toEqual([])
    }
  })

  test("the CLI prints what it created", async () => {
    const r = await cli([
      "report",
      "new",
      "--root",
      root,
      "cli-made",
      "--title",
      "From the CLI",
      "--form",
      "free",
    ])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/records[\\/]reports[\\/]/)
    expect((await cli(["report", "new", "--root", root, "x-y-z"])).code).toBe(2)
  })
})
