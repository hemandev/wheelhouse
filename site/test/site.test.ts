import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { plainText, renderMarkdown } from "../src/markdown.ts"
import { loadConfig } from "../src/config.ts"
import { nextStep, readFrontMatter, readRecords } from "../src/records.ts"
import { buildSite, pageLink } from "../src/site/build.tsx"
import { setupSite, WORKFLOW_TARGET } from "../src/site/setup.ts"
import { walkFiles } from "../src/util.ts"
import { createEngine, search } from "../src/client/search-core.ts"
import type { SearchIndex } from "../src/client/search-core.ts"
import { makeFixture, NOW } from "./fixture.ts"

process.env.CHROME_PATH = "none"

const CLI = join(import.meta.dir, "..", "src", "cli.ts")
let tmp: string
let root: string

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "wh-site-test-"))
  root = join(tmp, "ops")
  makeFixture(root, { withReport: true, bigEvidence: true, withKinds: true })
})

afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const read = (p: string) => readFileSync(p, "utf-8")

async function cli(args: string[]) {
  const p = Bun.spawn(["bun", CLI, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CHROME_PATH: "none" },
  })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { code: await p.exited, out, err }
}

describe("records", () => {
  test("front matter, sessions, evidence and next step", () => {
    const all = readRecords(root)
    const inv = all.find((r) => r.slug === "backup-fails")
    expect(inv?.title).toBe("Nightly backup fails")
    expect(inv?.sessions.map((s) => s.name)).toEqual(["01-sam-rivera-start", "02-sam-rivera-check-the-mount"])
    expect(inv?.lastActivity).toBe("2026-11-13")
    expect(inv?.next).toBe("add a mount check before the job")
    expect(inv?.evidence.map((e) => e.rel)).toContain("notes/timeline.md")
    expect(all.find((r) => r.slug === "secret-thing")?.share).toBe(false)
    expect(all.find((r) => r.kind === "report")?.form).toBe("census")
  })

  test("front matter problems are reported, not thrown", () => {
    expect(readFrontMatter("---\ntitle: [unclosed\n---\nbody").error).toContain("does not parse")
    expect(readFrontMatter("no front matter").body).toBe("no front matter")
    expect(nextStep("## Hand-off\n\nNext:\n\n(nothing)\n\nNext: do it\n")).toBe("do it")
  })
})

describe("markdown", () => {
  test("headings get ids and anchors; tables scroll; links can be rewritten", () => {
    const { html, headings } = renderMarkdown(
      "# Title\n\n## Where it stands\n\n## Where it stands\n\n| a |\n| - |\n| 1 |\n\n[s](sessions/01-x.md)",
      {
        dropTitle: true,
        link: (h) => pageLink(h, "/nowhere"),
      },
    )
    expect(html).not.toContain("<h1")
    expect(html).toContain('id="where-it-stands"')
    expect(html).toContain('id="where-it-stands-2"')
    expect(html).toContain('href="#where-it-stands"')
    expect(html).toContain('<div class="wh-table"><table>')
    expect(html).toContain('href="sessions/01-x.html"')
    expect(headings.map((h) => h.id)).toEqual(["where-it-stands", "where-it-stands-2"])
  })

  test("links between records become links between pages", () => {
    expect(pageLink("../../workstreams/x/plan.md#plan", "/r")).toBe("../../workstreams/x/index.html#plan")
    expect(pageLink("investigation.md", "/r")).toBe("index.html")
    expect(pageLink("../reports/x/", "/r")).toBe("../reports/x/index.html")
    expect(pageLink("evidence/a.csv", "/r")).toBe("evidence/a.csv")
  })
})

describe("build", () => {
  let out: string
  let result: Awaited<ReturnType<typeof buildSite>>

  beforeAll(async () => {
    out = join(tmp, "site")
    result = await buildSite({ root, out, now: NOW })
  })

  test("writes every page, shared records only", () => {
    expect(result.errors).toEqual([])
    expect(result.leftOut).toBe(2)
    for (const p of [
      "index.html",
      "404.html",
      "activity/index.html",
      "people/index.html",
      "people/sam-rivera.html",
      "search/index.html",
      "investigations/index.html",
      "investigations/2026-11-10-backup-fails/index.html",
      "investigations/2026-11-10-backup-fails/sessions/02-sam-rivera-check-the-mount.html",
      "investigations/2026-11-10-backup-fails/evidence/notes/timeline.md",
      "investigations/2026-11-10-backup-fails/evidence/notes/timeline.html",
      "workstreams/2026-11-12-mount-check/index.html",
      "reports/2026-11-14-backup-growth/index.html",
      "reports/2026-11-14-backup-growth/report.html",
      "reports/2026-11-14-backup-growth/evidence/backups.csv",
      "assets/site.css",
      "assets/site.js",
      "assets/search-index.js",
    ])
      expect(existsSync(join(out, p))).toBe(true)
    expect(existsSync(join(out, "investigations/2026-11-11-secret-thing"))).toBe(false)
  })

  test("hidden always hides, so the filters that hide grid rows and flex cards work", () => {
    const css = read(join(out, "assets/site.css")).replaceAll(/\s+/g, " ")
    expect(css).toContain("[hidden] { display: none !important; }")
  })

  test("nothing from a private record leaks anywhere", () => {
    for (const f of walkFiles(out)) expect(read(f).includes("zebracorn")).toBe(false)
  })

  test("an evidence Markdown note is a page too, and links to it land there", () => {
    const dir = join(out, "investigations/2026-11-10-backup-fails")
    const note = read(join(dir, "evidence/notes/timeline.html"))
    expect(note).toContain("mount goes stale")
    expect(note).toContain("<h1>Timeline</h1>")
    expect(note).toContain(
      'href="../../../../investigations/2026-11-10-backup-fails/evidence/notes/timeline.md">Raw',
    )
    expect(note).toContain('href="../excerpt.log"')
    const rec = read(join(dir, "index.html"))
    expect(rec).toContain('href="evidence/notes/timeline.html"')
    expect(rec).toContain('href="../../investigations/2026-11-10-backup-fails/evidence/notes/timeline.html"')
    expect(rec).toContain('href="../../investigations/2026-11-10-backup-fails/evidence/excerpt.log"')
  })

  test("evidence over 5 MB is left out, with a warning", () => {
    expect(existsSync(join(out, "investigations/2026-11-10-backup-fails/evidence/huge.bin"))).toBe(false)
    expect(result.warnings.join("\n")).toContain("huge.bin: over 5 MB")
  })

  test("every link is relative and points at a file in the build", () => {
    const broken: string[] = []
    for (const f of walkFiles(out).filter((p) => p.endsWith(".html") && !p.endsWith("404.html"))) {
      for (const m of read(f).matchAll(/\s(?:href|src)="([^"]*)"/g)) {
        const v = (m[1] ?? "").replaceAll("&amp;", "&")
        if (!v || v.startsWith("#") || /^(https?:|data:|mailto:)/.test(v)) continue
        if (v.startsWith("/")) broken.push(`${relative(out, f)}: absolute ${v}`)
        const target = resolve(dirname(f), decodeURIComponent(v.split(/[?#]/)[0] ?? ""))
        if (!existsSync(target)) broken.push(`${relative(out, f)}: ${v}`)
      }
    }
    expect(broken).toEqual([])
  })

  test("authors, issues, links, docs, quiet and redirect stubs all render", () => {
    const inv = read(join(out, "investigations/2026-11-10-backup-fails/index.html"))
    // authors: list — the co-author shows on the record page and the row.
    expect(inv).toContain('href="https://example.com/tracker/browse/OPS-41"')
    expect(inv).toMatch(/with <a class="author"/)
    const rows = read(join(out, "investigations/index.html"))
    expect(rows).toMatch(/\+1/)
    expect(rows).toContain("OPS-41")
    // links:, both directions, as chips.
    expect(inv).toContain("Check the NAS mount before backing up")
    const ws = read(join(out, "workstreams/2026-11-12-mount-check/index.html"))
    expect(ws).toContain("Nightly backup fails")
    // a quiet record says so on its page.
    expect(read(join(out, "investigations/2026-09-20-wifi-drops/index.html"))).toContain("quiet")
    // top-level documents get pages, a sidebar entry and a search entry.
    expect(existsSync(join(out, "workstreams/2026-11-12-mount-check/baseline.html"))).toBe(true)
    expect(existsSync(join(out, "investigations/2026-11-10-backup-fails/mount-check-design.html"))).toBe(true)
    expect(ws).toContain("baseline.html")
    expect(inv).toContain('href="mount-check-design.html"')
    // old link shapes keep working.
    for (const stub of [
      "investigations/2026-11-10-backup-fails/investigation.html",
      "workstreams/2026-11-12-mount-check/plan.html",
    ]) {
      expect(read(join(out, stub))).toContain('http-equiv="refresh" content="0;url=index.html"')
    }
    const js = read(join(out, "assets/search-index.js"))
    expect(js).toContain("Mount check design")
  })

  test("a link to a record this build leaves out shows nothing", () => {
    // secret-thing links from the backup investigation's front matter? Not in this fixture; check the reverse:
    // a private record never appears as a chip on a shared record's page.
    for (const f of walkFiles(out)) expect(read(f).includes("Private matter")).toBe(false)
  })

  test('not_concluded: this ops repo\'s wording of "not written yet" never counts as finished', () => {
    const dir = join(tmp, "notconcluded")
    cpSync(root, dir, { recursive: true })
    const file = join(dir, "records/investigations/2026-09-20-wifi-drops/investigation.md")
    writeFileSync(
      file,
      read(file).replace(
        "## Context",
        `## Conclusion\n\nNot written yet: the investigation is still open.\n\n## Context`,
      ),
    )
    writeFileSync(
      join(dir, "config.yaml"),
      read(join(dir, "config.yaml")).replace(
        "records:",
        '  not_concluded: ["Not written yet: the investigation is still open."]\nrecords:',
      ),
    )
    const all = readRecords(dir)
    expect(all.find((r) => r.slug === "wifi-drops")?.looksFinished).toBe(true)
    const cfg = readRecords(dir, {
      notConcluded: loadConfig(dir).notConcluded,
    })
    expect(cfg.find((r) => r.slug === "wifi-drops")?.looksFinished).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  test("pages render content, config and the report inside the frame", () => {
    const home = read(join(out, "index.html"))
    expect(home).toContain("<title>Homelab ops</title>")
    expect(home).toContain("What we are looking into")
    expect(home).toContain('href="https://example.com/homelab-ops"')
    expect(home).toContain("Wi-Fi drops in the evening")
    expect(home).toMatch(/Quiet.*no session for 14\+ days/s)
    const record = read(join(out, "investigations/2026-11-10-backup-fails/index.html"))
    expect(record).toContain('href="sessions/02-sam-rivera-check-the-mount.html"')
    expect(record).toContain('href="../../workstreams/2026-11-12-mount-check/index.html"')
    expect(record).toContain("add a mount check before the job")
    // Raw HTML in record Markdown passes through to the page.
    expect(record).toContain("<details>")
    expect(record).toContain("<summary>Restic version</summary>")
    expect(record).toContain("<p>restic 0.17.1</p>")
    const report = read(join(out, "reports/2026-11-14-backup-growth/index.html"))
    expect(report).toContain("The backup disk fills up in early 2028")
    expect(report).toContain('class="wh-chart-svg wh-chart-wide"')
    expect(report).toContain('href="../../investigations/2026-11-10-backup-fails/index.html"')
    expect(read(join(out, "activity/index.html"))).toContain("check the mount")
  })

  test("search index covers records, sessions, documents and evidence notes, in its own file", () => {
    const js = read(join(out, "assets/search-index.js"))
    const index = JSON.parse(js.slice(js.indexOf("=") + 1, js.lastIndexOf(";"))) as SearchIndex
    expect(index.v).toBe(2)
    const i = index.records.findIndex(
      (r) => r.t === "Nightly backup fails" && r.u === "investigations/2026-11-10-backup-fails/index.html",
    )
    expect(i).toBeGreaterThanOrEqual(0)
    expect(index.records[i]?.a).toEqual(["Sam Rivera", "Alex Chen"])
    const parts = index.parts.filter((p) => p.r === i)
    expect(parts.map((p) => p.y).toSorted()).toEqual(["d", "e", "r", "s", "s"])
    expect(parts.find((p) => p.y === "e")?.u).toBe(
      "investigations/2026-11-10-backup-fails/evidence/notes/timeline.html",
    )
    expect(index.records.some((r) => r.k === "Report")).toBe(true)
    // Code blocks stay out of the index.
    expect(js).not.toContain("codeblockonly")
    // Pages do not carry the index: it loads on the first search.
    expect(read(join(out, "index.html"))).not.toContain("__whSearch")
  })

  test("a word only in a session finds its record and links that session", () => {
    const js = read(join(out, "assets/search-index.js"))
    const engine = createEngine(JSON.parse(js.slice(js.indexOf("=") + 1, js.lastIndexOf(";"))) as SearchIndex)
    const [hit] = search(engine, "automountr")
    expect(hit?.rec.t).toBe("Nightly backup fails")
    expect(hit?.best.u).toBe(
      "investigations/2026-11-10-backup-fails/sessions/02-sam-rivera-check-the-mount.html",
    )
  })

  test("the index leaves out private records: nothing of theirs is searchable", () => {
    const js = read(join(out, "assets/search-index.js"))
    expect(js).not.toContain("zebracorn")
    expect(js).not.toContain("Private matter")
    expect(js).not.toContain("Digest for 13 November")
  })

  test("list pages: rows carry what the filter bar reads; the bar waits for the script", () => {
    const page = read(join(out, "investigations/index.html"))
    expect(page).toMatch(/<div class="list-bar" hidden="">/)
    expect(page).toContain('aria-pressed="true" data-list-status="active"')
    expect(page).toContain('data-path="investigations/2026-11-10-backup-fails/index.html"')
    expect(page).toContain('data-people="Sam Rivera|Alex Chen"')
    expect(page).toContain('data-refs="OPS-41"')
    expect(page).toContain('<option value="OPS-41">OPS-41</option>')
    // Without the script every record is listed, quiet and closed ones too.
    expect(page).toContain("Wi-Fi drops in the evening")
    const ws = read(join(out, "workstreams/index.html"))
    expect(ws).toContain("Rotate the proxy logs")
    // no tracker keys among workstreams: no ticket select
    expect(ws).not.toContain("data-list-ref")
    // A grouped kind gets the bar too; a dated series does not.
    expect(read(join(out, "audits/index.html"))).toContain("data-list")
    expect(read(join(out, "digests/index.html"))).not.toContain("data-list")
  })

  test("404.html links from the base path", async () => {
    const r = await buildSite({ root, out: join(tmp, "based"), base: "/ops/", now: NOW })
    expect(r.errors).toEqual([])
    expect(read(join(tmp, "based", "404.html"))).toContain('href="/ops/index.html"')
  })

  test("a recipe record renders with its runs", () => {
    expect(existsSync(join(out, "recipes/index.html"))).toBe(true)
    const index = read(join(out, "recipes/index.html"))
    expect(index).toContain("Triage overnight alerts")
    const page = read(join(out, "recipes/2026-11-13-alert-triage/index.html"))
    expect(page).toContain("Deduplicated alerts since the last run")
    expect(page).toContain("sessions/01-sam-rivera-first-run.html")
    // the home page has a Recipes section, and recipes never count as active work
    const home = read(join(out, "index.html"))
    expect(home).toMatch(/<h2 id="recipes-h">Recipes<\/h2>/)
    expect(read(join(out, "assets/search-index.js"))).toContain("Triage overnight alerts")
  })

  test("extra kinds: a dated series with a pager, and an index grouped per repo", () => {
    // The digest archive: 12 shared of 13, newest first, ten to a page.
    const one = read(join(out, "digests/index.html"))
    expect(one).toContain("Digest for 12 November")
    expect(one).toContain("latest")
    expect(one).toContain("digests/page-2.html")
    expect(one).not.toContain("Digest for 13 November")
    const two = read(join(out, "digests/page-2.html"))
    expect(two).toContain("Digest for 02 November")
    expect(two).not.toContain("Digest for 12 November")
    expect(two).toContain("digests/index.html")
    const all = read(join(out, "digests/all.html"))
    expect(all).toContain("Digest for 01 November")
    expect(all).toContain("Digest for 12 November")
    // Facet chips from front matter.
    expect(one).toMatch(/class="chip chip-facet" data-key="on_call">sam</)
    // The home page counts the kind and links its archive.
    const home = read(join(out, "index.html"))
    expect(home).toMatch(/<strong>12<\/strong> digests/)
    expect(home).toContain('href="digests/index.html"')
    // An index grouped by a front-matter key.
    const audits = read(join(out, "audits/index.html"))
    expect(audits).toContain("Dependency audit: api")
    expect(audits).toContain("P1")
    expect(audits).toContain('id="per-api"')
    // Private entries of an extra kind stay out, and old link shapes still redirect.
    expect(existsSync(join(out, "digests/2026-11-13-digest"))).toBe(false)
    expect(read(join(out, "digests/2026-11-01-digest/digest.html"))).toContain(
      'http-equiv="refresh" content="0;url=index.html"',
    )
    expect(read(join(out, "assets/search-index.js"))).toContain("Digest for 12 November")
  })

  test("--private includes every record and says so", async () => {
    const r = await buildSite({ root, out: join(tmp, "private"), private: true, now: NOW })
    expect(r.leftOut).toBe(0)
    expect(existsSync(join(tmp, "private", "investigations/2026-11-11-secret-thing/index.html"))).toBe(true)
    expect(read(join(tmp, "private", "index.html"))).toContain("Private preview")
  })

  test("refuses to overwrite a folder that is not a site build", async () => {
    const dir = join(tmp, "not-a-site")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "keep.txt"), "mine")
    await expect(buildSite({ root, out: dir, now: NOW })).rejects.toThrow("not an earlier site build")
    expect(existsSync(join(dir, "keep.txt"))).toBe(true)
    // An earlier build is fine to replace.
    await buildSite({ root, out: join(tmp, "site"), now: NOW })
  })
})

describe("cli", () => {
  test("build exits 0, prints a summary; usage errors exit 2; failures exit 1", async () => {
    const ok = await cli(["build", "--root", root, "--out", join(tmp, "cli-site")])
    expect(ok.code).toBe(0)
    expect(ok.out).toContain("2 private left out")
    expect((await cli(["build", "--root", root])).code).toBe(2)
    expect((await cli(["nope"])).code).toBe(2)
    expect((await cli(["build", "--root", join(tmp, "missing"), "--out", join(tmp, "x")])).code).toBe(1)
  })

  test("setup github-pages writes the workflow onto the records branch; static only prints", async () => {
    const msg = setupSite(root, "github-pages")
    expect(msg).toContain("Source: GitHub Actions")
    expect(msg).toContain("Enterprise Cloud")
    const wf = read(join(root, WORKFLOW_TARGET))
    expect(wf).toContain("branches: [records]")
    expect(wf).toContain("actions/deploy-pages")
    expect(wf).toContain("bun src/cli.ts scan records/")
    expect(wf).toContain("needs: [build, scan]")
    expect(setupSite(root, "github-pages")).toStartWith("Up to date")
    const r = await cli(["setup", "--root", root, "--host", "static"])
    expect(r.code).toBe(0)
    expect(r.out).toContain("upload that folder")
    expect((await cli(["setup", "--root", root, "--host", "ftp"])).code).toBe(2)
  })
})

test("search text joins inline markup to its words and keeps punctuation tight", () => {
  expect(
    plainText('<p>see <a href="x">the excerpt</a>. Then <code>restic</code>, <em>twice</em>.</p><p>Next</p>'),
  ).toBe("see the excerpt. Then restic, twice. Next")
})
