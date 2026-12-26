// Report families (`reports.forms`), the ops repo's report kit (`@ops/report`), `aliases:`, `report check` and the
// compile cache: what an ops repo with a daily digest and a weekly audit needs from the site.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { parseForms } from "../src/config.ts"
import { cacheRoot, checkReport, compileReport, reportHeader } from "../src/report/build.tsx"
import { forgetOps } from "../src/report/ops.ts"
import { buildSite } from "../src/site/build.tsx"
import { NOW } from "./fixture.ts"

let root = ""
let out = ""

function put(path: string, text: string) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

const digest = (date: string, extra = "") =>
  `---\ntitle: "Digest — ${date}"\ndate: ${date}\nform: digest\nauthor: bot\nsummary: "${date} in short"\naliases: digests/${date}\n${extra}---\n\nimport { Headline } from "@ops/report"\n\n<Headline text="Start here" />\n\nAll quiet on ${date}.\n`

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "wh-families-"))
  out = join(root, "..", `${root.split("/").pop()}-site`)
  put("ops.yaml", "name: team-ops\nmode: team\n")
  put(
    "config.yaml",
    `reports:\n  forms:\n    - name: digest\n      label: Digest\n      series: true\n    - name: dependency-audit\n      label: Dependency audit\n      per: repo\n      facets: [repo]\n    - name: memo\n      label: Not a family\n`,
  )
  put(
    "report-kit/index.tsx",
    `export function Headline({ text }: { text: string }) {\n  return <p className="headline">{text.toUpperCase()}</p>\n}\n`,
  )
  put("report-kit/style.css", ".headline { letter-spacing: 0.1em }\n")
  for (const d of ["2026-11-10", "2026-11-11", "2026-11-12"])
    put(`records/reports/${d}-digest/report.mdx`, digest(d))
  for (const [d, repo] of [
    ["2026-11-03", "client"],
    ["2026-11-10", "client"],
    ["2026-11-10", "api"],
  ] as const)
    put(
      `records/reports/${d}-audit-${repo}/report.mdx`,
      `---\ntitle: "Audit — ${repo} — ${d}"\ndate: ${d}\nform: dependency-audit\nrepo: ${repo}\n---\n\nFindings.\n`,
    )
  put(
    "records/reports/2026-11-09-disk-plan/report.mdx",
    `---\ntitle: Disk plan\ndate: 2026-11-09\nform: memo\n---\n\nA memo.\n`,
  )
  forgetOps()
  const r = await buildSite({ root, out, now: NOW })
  expect(r.errors).toEqual([])
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(out, { recursive: true, force: true })
})

const page = (p: string) => readFileSync(join(out, p), "utf-8")

describe("report families", () => {
  test("config: names, labels, folders; a built-in form is never a family", () => {
    const forms = parseForms([
      { name: "digest", series: true },
      { name: "dependency-audit", label: "Dependency audit", per: "repo" },
      { name: "memo" },
      { name: "Bad name!" },
    ])
    expect(forms.map((f) => [f.name, f.label, f.plural, f.folder, f.series, f.per])).toEqual([
      ["digest", "Digest", "Digests", "digests", true, ""],
      ["dependency-audit", "Dependency audit", "Dependency audits", "dependency-audits", false, "repo"],
    ])
  })

  test("the Reports page has a section per family and the rest under Other reports", () => {
    const hub = page("reports/index.html")
    expect(hub).toContain("Digests")
    expect(hub).toContain("Dependency audits")
    expect(hub).toContain("Other reports")
    expect(hub).toContain("Disk plan")
    expect(hub).toContain('href="../reports/digests/index.html"')
    expect(hub.indexOf("Digest — 2026-11-12")).toBeLessThan(hub.indexOf("Digest — 2026-11-11"))
  })

  test("each family has its own index; a per family is grouped", () => {
    expect(page("reports/digests/index.html")).toContain("3 digests")
    const audits = page("reports/dependency-audits/index.html")
    expect(audits).toContain(">api <")
    expect(audits).toContain(">client <")
  })

  test("home leads with each family's newest entry; the header names the family", () => {
    const home = page("index.html")
    expect(home).toContain('id="latest-h"')
    expect(home).toContain("Digest — 2026-11-12")
    expect(home).not.toContain("Digest — 2026-11-10</a>")
    expect(page("reports/2026-11-12-digest/index.html")).toContain('class="wh-kicker">Digest ·')
    expect(home).toContain('href="investigations/index.html"')
  })

  test("@ops/report: a report imports the ops repo's own components, and gets the kit's style.css", () => {
    const html = page("reports/2026-11-12-digest/index.html")
    expect(html).toContain('<p class="headline">START HERE</p>')
    expect(html).toContain(".headline { letter-spacing: 0.1em }")
    expect(page("reports/2026-11-03-audit-client/index.html")).not.toContain(".headline {")
  })

  test("a grouped family does not repeat its group as a chip; 'and more' only when there is more", () => {
    const audits = page("reports/dependency-audits/index.html")
    expect(audits).not.toContain('title="repo"')
    expect(page("reports/index.html")).toContain("and more")
  })

  test("aliases: an old address redirects to the report", () => {
    const stub = page("digests/2026-11-11/index.html")
    expect(stub).toContain('http-equiv="refresh"')
    expect(stub).toContain("../../reports/2026-11-11-digest/index.html")
    expect(existsSync(join(out, "digests/2026-11-11.html"))).toBe(true)
  })
})

describe("report check and the cache", () => {
  test("check passes a good report and explains a broken one", async () => {
    const good = await checkReport(join(root, "records/reports/2026-11-12-digest"))
    expect(good.ok).toBe(true)
    put("records/reports/2026-11-13-digest/report.mdx", digest("2026-11-13").replace("All quiet", "{oops"))
    const bad = await checkReport(join(root, "records/reports/2026-11-13-digest"))
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain("report.mdx")
    rmSync(join(root, "records/reports/2026-11-13-digest"), { recursive: true })
  })

  test("a second compile of the same inputs comes from the cache, a change does not", async () => {
    const dir = join(root, "records/reports/2026-11-10-digest")
    const cache = join(root, ".cache", "report", "compiled")
    const before = existsSync(cache) ? readdirSync(cache).length : 0
    await compileReport(dir)
    const after = readdirSync(cache).length
    await compileReport(dir)
    expect(readdirSync(cache).length).toBe(after)
    expect(after).toBeGreaterThanOrEqual(before)
    writeFileSync(join(dir, "report.mdx"), digest("2026-11-10").replace("All quiet", "Busy"))
    const r = await compileReport(dir)
    expect(r.body).toContain("Busy on 2026-11-10")
    expect(readdirSync(cache).length).toBe(after + 1)
  })

  test("the cache lives in the ops repo, never in records/ (a git worktree of its own)", () => {
    const ops = mkdtempSync(join(tmpdir(), "wh-cacheroot-"))
    try {
      writeFileSync(join(ops, "ops.yaml"), "name: x\n")
      mkdirSync(join(ops, "records", "reports", "r"), { recursive: true })
      writeFileSync(join(ops, "records", ".git"), "gitdir: ../.git/worktrees/records\n")
      expect(cacheRoot(join(ops, "records", "reports", "r"))).toBe(join(ops, ".cache"))
      rmSync(join(ops, "ops.yaml"))
      expect(cacheRoot(join(ops, "records", "reports", "r"))).toBe(join(ops, "records", ".cache"))
    } finally {
      rmSync(ops, { recursive: true, force: true })
    }
  })

  test("the header's kicker uses the family label", () => {
    const html = reportHeader(
      {
        title: "x",
        summary: "",
        author: "",
        date: "2026-11-10",
        form: "dependency-audit",
        status: "open",
        share: true,
        record: "",
      },
      root,
    )
    expect(html).toContain("Dependency audit · ")
  })
})
