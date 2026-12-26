// `build`: the static site. Reads records/, keeps the shared ones (all with --private), renders every page with
// React on the server, copies evidence, builds reports inside the site frame (plus their single-file version), and
// writes the assets: one stylesheet, one small script, and the search index.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { loadConfig } from "../config.ts"
import { renderMarkdown } from "../markdown.ts"
import { allKinds, readFrontMatter, readRecords, setKinds } from "../records.ts"
import { MAX_REPORT, compileReport, reportHeader, standaloneHtml } from "../report/build.tsx"
import { siteCss } from "../styles.ts"
import { SiteError, slugify } from "../util.ts"
import type { PageContext } from "./layout.tsx"
import { IndexBuilder, indexScript } from "./search-index.ts"
import { familyOf, setForms } from "./forms.ts"
import {
  ActivityPage,
  FAMILY_PAGE,
  FamilyIndexPage,
  ReportsHubPage,
  DocPage,
  EvidencePage,
  evidencePage,
  HomePage,
  KindIndexPage,
  MAX_EVIDENCE,
  NotFoundPage,
  PeoplePage,
  PersonPage,
  SERIES_PAGE,
  SeriesIndexPage,
  people,
  setExtraKinds,
  RecordPage,
  ReportPage,
  SearchPage,
  SessionPage,
} from "./pages.tsx"

const MARKER = ".wheelhouse-site"

const aliasesOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x).trim()).filter(Boolean)
const escapeAttr = (t: string) => t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

const MAIN_FILES = () => new Set(allKinds().map((k) => k.main))

export interface BuildOptions {
  root: string
  out: string
  private?: boolean
  // URL path the site is served under (e.g. /ops/): used by 404.html, which a host serves at any depth.
  base?: string
  now?: Date
}

export interface BuildResult {
  out: string
  pages: number
  records: number
  leftOut: number
  evidence: number
  warnings: string[]
  errors: string[]
}

// Relative links between Markdown files become links between pages: x.md → x.html, a main file or a folder → its
// index.html.
export function pageLink(href: string, fromDir: string): string {
  const hashAt = href.indexOf("#")
  const path = hashAt !== -1 ? href.slice(0, hashAt) : href
  const hash = hashAt !== -1 ? href.slice(hashAt) : ""
  if (!path) return href
  if (path.endsWith("/")) return `${path}index.html${hash}`
  const name = path.split("/").at(-1) ?? ""
  if (MAIN_FILES().has(name)) return `${path.slice(0, -name.length)}index.html${hash}`
  if (path.endsWith(".md")) return `${path.slice(0, -3)}.html${hash}`
  if (!name.includes(".")) {
    const abs = resolve(fromDir, decodeURIComponent(path))
    if (
      existsSync(abs) &&
      statSync(abs).isDirectory() &&
      allKinds().some((k) => existsSync(join(abs, k.main)))
    )
      return `${path}/index.html${hash}`
  }
  return href
}

function rewriteHtmlLinks(html: string, fromDir: string): string {
  return html.replaceAll(/\shref="([^"#:][^":]*)"/g, (whole, href: string) => {
    if (href.startsWith("//")) return whole
    return ` href="${pageLink(href, fromDir)}"`
  })
}

function prepareOut(out: string) {
  if (existsSync(out)) {
    const names = readdirSync(out)
    if (names.length && !names.includes(MARKER))
      throw new SiteError(
        `${out} is not empty and is not an earlier site build; choose an empty or new folder for --out`,
      )
    rmSync(out, { recursive: true, force: true })
  }
  mkdirSync(out, { recursive: true })
}

async function bundleClient(): Promise<string> {
  const r = await Bun.build({
    entrypoints: [join(import.meta.dir, "..", "client", "site.ts")],
    target: "browser",
    format: "iife",
    minify: true,
    throw: false,
  })
  if (!r.success) throw new SiteError(r.logs.map((l) => l.message).join("\n"))
  return (await r.outputs[0]?.text()) ?? ""
}

export async function buildSite(opts: BuildOptions): Promise<BuildResult> {
  const root = resolve(opts.root)
  const out = resolve(opts.out)
  if (!existsSync(join(root, "records")))
    throw new SiteError(`no records/ folder in ${root} (is --root the ops repo?)`)
  if (out === root || root.startsWith(`${out}/`) || out === join(root, "records"))
    throw new SiteError("--out must be a folder of its own, not the ops repo or records/")
  const now = opts.now ?? new Date()
  const config = loadConfig(root)
  setKinds(config.kinds)
  setExtraKinds(config.kinds)
  setForms(config.forms)
  const all = readRecords(root, { notConcluded: config.notConcluded })
  const records = opts.private ? all : all.filter((r) => r.share)
  const warnings: string[] = []
  const errors: string[] = []
  const search = new IndexBuilder()
  let pages = 0
  let evidence = 0

  prepareOut(out)
  const write = (path: string, data: string | Uint8Array) => {
    const file = join(out, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const ctxFor = (path: string): PageContext => ({
    config,
    rel: "../".repeat(path.split("/").length - 1),
    now,
    privateBuild: Boolean(opts.private),
  })
  const page = (path: string, render: (ctx: PageContext) => ReactElement) => {
    write(path, `<!doctype html>\n${renderToStaticMarkup(render(ctxFor(path)))}`)
    pages++
  }

  for (const r of records) {
    if (r.error) warnings.push(`${r.path}: ${r.error}`)
    const base = `${r.path}/index.html`
    let at = 0
    const kind = allKinds().find((k) => k.kind === r.kind)?.label ?? r.kind

    if (r.kind === "report") {
      let header = reportHeader({
        title: r.title,
        summary: r.summary,
        author: r.author,
        date: r.date,
        form: r.form || "free",
        status: r.status,
        share: r.share,
        record: r.related,
      })
      let body = ""
      let css = ""
      let script: string | null = null
      let error: string | undefined
      let standalone = false
      try {
        const rep = await compileReport(r.abs)
        header = reportHeader(rep.meta, root)
        body = rewriteHtmlLinks(rep.body, r.abs)
        css = rep.css
        if (rep.script) {
          script = `${r.path}/report.js`
          write(script, rep.script)
        }
        for (const a of rep.assets) {
          const src = resolve(r.abs, decodeURIComponent(a.split(/[?#]/)[0] ?? ""))
          if (!src.startsWith(r.abs) || !existsSync(src)) continue
          const rel = src
            .slice(r.abs.length + 1)
            .split("\\")
            .join("/")
          if (rel.startsWith("evidence/")) continue
          write(`${r.path}/${rel}`, readFileSync(src))
        }
        const single = standaloneHtml(rep, now)
        if (single.length > MAX_REPORT)
          errors.push(
            `${r.path}: the self-contained report is over ${"4.5 MB"}; it was not written — load data from evidence files instead of inlining it`,
          )
        else write(`${r.path}/report.html`, single)
        standalone = true
      } catch (error_) {
        error = (error_ as Error).message
        errors.push(`${r.path}: ${error}`)
      }
      page(base, (ctx) => (
        <ReportPage
          r={r}
          all={records}
          header={header}
          body={body}
          css={css}
          script={script}
          standalone={standalone}
          error={error}
          ctx={ctx}
        />
      ))
      at = search.record(r, { url: base, kind: familyOf(r)?.label ?? "Report", html: body })
    } else {
      const { html } = renderMarkdown(r.body, { dropTitle: true, link: (h) => pageLink(h, r.abs) })
      page(base, (ctx) => <RecordPage r={r} all={records} html={html} ctx={ctx} />)
      at = search.record(r, { url: base, kind, html })
    }

    // A top-level document of the record (baseline, findings): a page of its own, so links to it land.
    for (const d of r.docs) {
      const path = `${r.path}/${d.name}.html`
      const { html } = renderMarkdown(readFileSync(join(r.abs, d.rel), "utf-8"), {
        link: (h) => pageLink(h, r.abs),
      })
      page(path, (ctx) => <DocPage r={r} d={d} html={html} ctx={ctx} />)
      search.part(at, { y: "d", u: path, h: d.title, a: r.author, d: r.date, html })
    }

    // Old link shapes (`<dir>/investigation`, `<dir>/plan`) keep working.
    const main = allKinds().find((k) => k.kind === r.kind)?.main ?? ""
    if (main.endsWith(".md")) {
      const stub = `<!doctype html>
<html lang="en"><head><title>${r.title}</title><link rel="canonical" href="index.html"><meta http-equiv="refresh" content="0;url=index.html"></head>
<body><p>This page has moved to <a href="index.html">${r.title}</a>.</p></body></html>
`
      write(`${r.path}/${main.replace(/\.md$/, ".html")}`, stub)
      pages++
    }

    for (const s of r.sessions) {
      const path = `${r.path}/sessions/${s.name}.html`
      const { html } = renderMarkdown(s.body, {
        dropTitle: true,
        link: (h) => pageLink(h, join(r.abs, "sessions")),
      })
      page(path, (ctx) => <SessionPage r={r} s={s} html={html} ctx={ctx} />)
      search.part(at, { y: "s", u: path, h: s.angle, a: s.author, d: s.date, html })
    }

    for (const e of r.evidence) {
      if (e.size > MAX_EVIDENCE) {
        warnings.push(`${r.path}/evidence/${e.rel}: over 5 MB, not published`)
        continue
      }
      const target = join(out, r.path, "evidence", e.rel)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(e.abs, target)
      evidence++
      // A Markdown note in evidence is published as it is and as a page next to it (`x.md` → `x.html`, where links
      // to it from the record already point); its prose is searched with the record.
      if (/\.md$/i.test(e.rel)) {
        const fm = readFrontMatter(readFileSync(e.abs, "utf-8"))
        const h1 = fm.body.match(/^\s*#\s+(.+)$/m)?.[1]?.trim() ?? ""
        const title = (typeof fm.meta.title === "string" && fm.meta.title.trim()) || h1 || e.rel
        let html: string
        try {
          html = renderMarkdown(fm.body, {
            dropTitle: Boolean(h1) && title === h1,
            link: (h) => pageLink(h, dirname(e.abs)),
          }).html
        } catch (error_) {
          warnings.push(
            `${r.path}/evidence/${e.rel}: ${(error_ as Error).message}; published as Markdown only`,
          )
          continue
        }
        const pageRel = evidencePage(r, e)
        const url = `${r.path}/evidence/${(pageRel ?? e.rel).split("/").map(encodeURIComponent).join("/")}`
        if (pageRel) {
          const path = `${r.path}/evidence/${pageRel}`
          page(path, (ctx) => <EvidencePage r={r} e={e} title={title} html={html} ctx={ctx} />)
        }
        search.part(at, {
          y: "e",
          u: url,
          h: title === e.rel ? e.rel : `${title} (${e.rel})`,
          a: "",
          d: r.lastActivity,
          html,
        })
      }
    }
  }

  // `aliases:` in a record's front matter: older addresses of it (a page that moved, a link in chat or a tracker)
  // that redirect to its page. Written last, and never over a page the site already has.
  for (const r of records) {
    for (const raw of aliasesOf(r.meta.aliases)) {
      const alias = raw.replace(/^\/+/, "").replace(/(\/|\/index\.html|\.html)$/, "")
      if (!/^[A-Za-z0-9][\w./-]*$/.test(alias) || alias.split("/").includes("..")) {
        warnings.push(`${r.path}: alias ${JSON.stringify(raw)} is not a path inside the site; left out`)
        continue
      }
      const target = `${r.path}/index.html`
      const depth = alias.split("/").length
      for (const [file, up] of [
        [`${alias}/index.html`, depth],
        [`${alias}.html`, depth - 1],
      ] as const) {
        if (existsSync(join(out, file))) {
          warnings.push(`${r.path}: alias ${alias} would replace ${file}; left out`)
          continue
        }
        const url = `${"../".repeat(up)}${target}`
        write(
          file,
          `<!doctype html>
<html lang="en"><head><title>${escapeAttr(r.title)}</title><link rel="canonical" href="${url}"><meta http-equiv="refresh" content="0;url=${url}"></head>
<body><p>This page has moved to <a href="${url}">${escapeAttr(r.title)}</a>.</p></body></html>
`,
        )
        pages++
      }
    }
  }

  page("index.html", (ctx) => <HomePage records={records} ctx={ctx} />)
  // The Reports page: each report family a section, then the rest; and each family's own index.
  page("reports/index.html", (ctx) => <ReportsHubPage records={records} ctx={ctx} />)
  for (const f of config.forms) {
    const total = Math.max(1, Math.ceil(records.filter((r) => familyOf(r) === f).length / FAMILY_PAGE))
    for (let p = 1; p <= (f.per ? 1 : total); p++)
      page(p === 1 ? `reports/${f.folder}/index.html` : `reports/${f.folder}/page-${p}.html`, (ctx) => (
        <FamilyIndexPage form={f} records={records} ctx={ctx} page={p} pages={total} />
      ))
    if (!f.per && total > 1)
      page(`reports/${f.folder}/all.html`, (ctx) => (
        <FamilyIndexPage form={f} records={records} ctx={ctx} page={0} pages={total} />
      ))
  }
  for (const k of allKinds()) {
    if (k.kind === "report") continue
    const spec = config.kinds.find((x) => x.name === k.kind)
    const list = records.filter((r) => r.kind === k.kind)
    if (spec?.series) {
      // A dated series is an archive, newest first, paged: the latest page sits at index.html.
      const total = Math.max(1, Math.ceil(list.length / SERIES_PAGE))
      for (let p = 1; p <= total; p++) {
        const file = p === 1 ? `${k.folder}/index.html` : `${k.folder}/page-${p}.html`
        page(file, (ctx) => (
          <SeriesIndexPage kind={k.kind} records={records} ctx={ctx} page={p} pages={total} />
        ))
      }
      page(`${k.folder}/all.html`, (ctx) => (
        <SeriesIndexPage kind={k.kind} records={records} ctx={ctx} page={0} pages={total} />
      ))
    } else if (spec?.per)
      page(`${k.folder}/index.html`, (ctx) => <KindIndexPage kind={k.kind} records={records} ctx={ctx} />)
    else page(`${k.folder}/index.html`, (ctx) => <KindIndexPage kind={k.kind} records={records} ctx={ctx} />)
  }
  const list = people(records)
  page("people/index.html", (ctx) => <PeoplePage list={list} ctx={ctx} />)
  for (const p of list) page(`people/${slugify(p.name)}.html`, (ctx) => <PersonPage p={p} ctx={ctx} />)
  page("activity/index.html", (ctx) => <ActivityPage records={records} ctx={ctx} />)
  page("search/index.html", (ctx) => <SearchPage records={records} ctx={ctx} />)

  // A host serves 404.html at whatever path was asked for, so its links need the site's absolute base.
  const base = opts.base ? `/${opts.base.replaceAll(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/") : ""
  write(
    "404.html",
    `<!doctype html>\n${renderToStaticMarkup(<NotFoundPage ctx={{ ...ctxFor("404.html"), rel: base }} />)}`,
  )
  pages++

  write("assets/site.css", siteCss())
  write("assets/site.js", await bundleClient())
  write("assets/search-index.js", indexScript(search.build()))
  write(
    MARKER,
    `${JSON.stringify({ built: now.toISOString(), records: records.length, private: Boolean(opts.private) }, null, 2)}\n`,
  )

  return {
    out,
    pages,
    records: records.length,
    leftOut: all.length - records.length,
    evidence,
    warnings,
    errors,
  }
}
