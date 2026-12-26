// Builds a report folder: data step, MDX compile, server render (twice when Mermaid diagrams need rendering), then
// either one self-contained report.html (CSS, images and any client script inlined) or the parts the site needs to
// show it inside its own pages.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, extname, join, relative, resolve } from "node:path"
import type { ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { findChrome } from "../chrome.ts"
import { readFrontMatter } from "../records.ts"
import { reportCss } from "../styles.ts"
import { SiteError, escapeHtml, formatBytes, formatDate, localDate, normDate, walkFiles } from "../util.ts"
import { bundleImport, CompileError, siteDir } from "./bundle.ts"
import { DataError, runData } from "./data.ts"
import type { Check } from "./data.ts"
import { ENHANCE_JS, needsEnhance } from "./enhance.ts"
import { renderDiagrams } from "./mermaid.ts"
import { formLabel, opsReports, opsRoot } from "./ops.ts"
import * as primitives from "./primitives.tsx"
import { hashText, newState, setState } from "./state.ts"

export class ReportError extends SiteError {
  override name = "ReportError"
}

export const FORMS: Record<string, string> = {
  memo: "Memo",
  decision: "Decision",
  narrative: "Narrative",
  explainer: "Explainer",
  census: "Census",
  "before-after": "Before and after",
  design: "Design",
  itinerary: "Itinerary",
  free: "",
}

export interface ReportMeta {
  title: string
  summary: string
  author: string
  date: string
  form: string
  status: string
  share: boolean
  record: string
}

export interface CompiledReport {
  dir: string
  slug: string
  meta: ReportMeta
  checks: Check[]
  // The rendered body (MDX content only), diagrams resolved.
  body: string
  // Relative paths of local files the body points at with src= (images).
  assets: string[]
  // style.css from the report folder, if any.
  css: string
  // client.ts from the report folder, bundled for the browser, if any.
  script: string
}

// Where diagram renders are cached: <ops repo>/.cache/report, else the nearest git checkout's, or the temp
// folder outside one. The ops repo wins over a nearer .git: records/ is a git worktree of its own, and a cache
// there would be committed with the records.
const MARKERS = [["ops.yaml", "kernel.yaml"], [".git"]]

export function cacheRoot(dir: string): string {
  for (const marks of MARKERS) {
    let d = resolve(dir)
    for (;;) {
      const here = d
      if (marks.some((m) => existsSync(join(here, m)))) return join(here, ".cache")
      const up = dirname(here)
      if (up === here) break
      d = up
    }
  }
  return join(tmpdir(), "wheelhouse-cache")
}

const str = (v: unknown) => (v == null ? "" : String(v).trim())

export function readMeta(dir: string): ReportMeta {
  const file = join(dir, "report.mdx")
  if (!existsSync(file)) throw new ReportError(`${dir}: no report.mdx here`)
  const fm = readFrontMatter(readFileSync(file, "utf-8"))
  if (fm.error) throw new ReportError(`${file}: ${fm.error}`)
  const m = fm.meta
  const s = str
  return {
    title: s(m.title) || basename(dir),
    summary: s(m.summary),
    author: s(m.author),
    date: normDate(m.date) || normDate(basename(dir)),
    form: s(m.form) || "free",
    status: s(m.status) || "open",
    share: m.share !== false,
    record: s(m.record),
  }
}

async function bundleClient(file: string): Promise<string> {
  const r = await Bun.build({
    entrypoints: [file],
    target: "browser",
    format: "esm",
    minify: true,
    throw: false,
    plugins: [
      {
        name: "site-modules",
        setup(b) {
          b.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === "entry-point-build") return
            return { path: Bun.resolveSync(args.path, siteDir) }
          })
        },
      },
    ],
  })
  if (!r.success) throw new ReportError(r.logs.map((l) => l.message).join("\n"))
  return (await r.outputs[0]?.text()) ?? ""
}

export interface CompileOptions {
  /** A check, not a build: diagrams are not drawn (no browser), so it stays well under a second. */
  fast?: boolean
  /** Reuse a build of the same inputs (default true). */
  cache?: boolean
}

/** The ops repo kit's style.css, when this report imports "@ops/report". */
function kitCss(dir: string): string {
  const uses = ["report.mdx", "data.ts", "data.tsx"].some((f) => {
    const file = join(dir, f)
    return existsSync(file) && readFileSync(file, "utf-8").includes("@ops/report")
  })
  const { kit } = opsReports(opsRoot(dir))
  const file = kit ? join(kit, "style.css") : ""
  return uses && file && existsSync(file) ? readFileSync(file, "utf-8") : ""
}

// What a compile depends on besides the report folder: the kernel's report code. A kernel upgrade changes it, and
// with it every cache key.
let kernelKey: string | undefined
function kernelHash(): string {
  if (kernelKey === undefined) {
    const files = [
      "build.tsx",
      "bundle.ts",
      "data.ts",
      "primitives.tsx",
      "state.ts",
      "ops.ts",
      "enhance.ts",
    ].map((f) => join(import.meta.dir, f))
    files.push(join(import.meta.dir, "..", "markdown.ts"))
    kernelKey = hashText(files.map((f) => (existsSync(f) ? readFileSync(f, "utf-8") : "")).join("\0"))
  }
  return kernelKey
}

/** Everything a compile reads: the report folder (not its built page or sessions) and the ops repo's kit. */
function inputsKey(dir: string, diagrams: boolean): string {
  const h = new Bun.CryptoHasher("sha256")
  h.update(`${kernelHash()}\0${diagrams ? "diagrams" : "source"}\0`)
  const add = (base: string, label: string) => {
    for (const f of walkFiles(base)) {
      const rel = relative(base, f).split("\\").join("/")
      if (label === "report" && (rel === "report.html" || rel.startsWith("sessions/") || rel.startsWith(".")))
        continue
      h.update(`${label}:${rel}\0`)
      h.update(readFileSync(f))
      h.update("\0")
    }
  }
  add(dir, "report")
  const kit = opsReports(opsRoot(dir)).kit
  if (kit) add(kit, "kit")
  return h.digest("hex").slice(0, 24)
}

type Cached = Omit<CompiledReport, "dir" | "slug" | "meta">

export async function compileReport(dirArg: string, opts: CompileOptions = {}): Promise<CompiledReport> {
  const dir = resolve(dirArg)
  const meta = readMeta(dir)
  const slug = basename(dir).replace(/^\d{4}-\d{2}-\d{2}-/, "")
  const diagrams = !opts.fast && findChrome() != null
  const useCache = opts.cache !== false
  const key = useCache ? inputsKey(dir, diagrams) : ""
  const cacheFile = join(cacheRoot(dir), "report", "compiled", `${key}.json`)
  if (useCache && existsSync(cacheFile)) {
    try {
      return { dir, slug, meta, ...(JSON.parse(readFileSync(cacheFile, "utf-8")) as Cached) }
    } catch {
      // a broken cache entry is rebuilt
    }
  }
  let data: Record<string, unknown>
  let checks: Check[]
  try {
    ;({ data, checks } = await runData(dir, bundleImport))
  } catch (error) {
    if (error instanceof DataError || error instanceof CompileError) throw new ReportError(error.message)
    throw new ReportError(`data.ts: ${(error as Error).message}`)
  }
  let mod: Record<string, unknown>
  try {
    mod = await bundleImport(join(dir, "report.mdx"))
  } catch (error) {
    throw new ReportError((error as Error).message)
  }
  const Content = mod.default as ComponentType<Record<string, unknown>>
  const components = { Diagram: primitives.Diagram }
  const state = newState(diagrams)
  const render = () => {
    setState(state)
    try {
      return renderToStaticMarkup(<Content data={data} components={components} />)
    } catch (error) {
      throw new ReportError(`report.mdx: ${(error as Error).message}`)
    } finally {
      setState(undefined)
    }
  }
  let body = render()
  if (state.needed.size && state.canRenderDiagrams) {
    const results = await renderDiagrams(state.needed, join(cacheRoot(dir), "report", "mermaid"))
    for (const [k, v] of results) state.diagrams.set(k, v)
    state.needed.clear()
    body = render()
  }
  const assets = [...body.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/g)]
    .map((m) => decodeEntities(m[1] ?? ""))
    .filter(isLocal)
  const cssFile = join(dir, "style.css")
  const clientFile = ["client.ts", "client.tsx", "client.js"]
    .map((f) => join(dir, f))
    .find((f) => existsSync(f))
  const out: Cached = {
    checks,
    body,
    assets: [...new Set(assets)],
    // The kit's style.css comes with every report that uses the kit, before the report's own.
    css: [kitCss(dir), existsSync(cssFile) ? readFileSync(cssFile, "utf-8") : ""].filter(Boolean).join("\n"),
    // The report's own client.ts, then the small script that makes DataTables filterable, when it has one.
    script: [clientFile ? await bundleClient(clientFile) : "", needsEnhance(body) ? ENHANCE_JS : ""]
      .filter(Boolean)
      .join("\n"),
  }
  if (useCache) {
    try {
      mkdirSync(dirname(cacheFile), { recursive: true })
      writeFileSync(cacheFile, JSON.stringify(out))
    } catch {
      // no cache is only slower
    }
  }
  return { dir, slug, meta, ...out }
}

/** A report compiles, its data checks pass and its links resolve: what `report check` prints, one per folder. */
export interface CheckResult {
  dir: string
  ok: boolean
  error?: string
  warnings: string[]
  checks: number
}

export async function checkReport(dirArg: string): Promise<CheckResult> {
  const dir = resolve(dirArg)
  try {
    const r = await compileReport(dir, { fast: true })
    return { dir, ok: true, warnings: checkLinks(r.body, dir), checks: r.checks.length }
  } catch (error) {
    return { dir, ok: false, error: (error as Error).message, warnings: [], checks: 0 }
  }
}

const decodeEntities = (s: string) =>
  s.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<")

const isLocal = (href: string) =>
  href !== "" && !href.startsWith("#") && !href.startsWith("//") && !/^[a-z][a-z0-9+.-]*:/i.test(href)

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".avif": "image/avif",
}

export function inlineImages(html: string, dir: string): string {
  return html.replaceAll(/(<img\b[^>]*?\ssrc=")([^"]+)(")/g, (whole, a: string, src: string, b: string) => {
    const rel = decodeEntities(src)
    if (!isLocal(rel)) return whole
    const file = join(dir, rel.split(/[?#]/)[0] ?? "")
    const mime = MIME[extname(file).toLowerCase()]
    if (!mime || !existsSync(file)) return whole
    return `${a}data:${mime};base64,${readFileSync(file).toString("base64")}${b}`
  })
}

// Broken in-page anchors and links to files missing from the report folder.
export function checkLinks(html: string, dir: string): string[] {
  const problems: string[] = []
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => decodeEntities(m[1] ?? "")))
  for (const m of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const value = decodeEntities(m[2] ?? "")
    if (value.startsWith("#")) {
      const id = decodeURIComponent(value.slice(1))
      if (id && !ids.has(id)) problems.push(`broken anchor: ${value}`)
    } else if (isLocal(value) && !value.startsWith("data:")) {
      const path = decodeURIComponent(value.split(/[?#]/)[0] ?? "")
      if (path && !existsSync(join(dir, path))) problems.push(`missing file: ${value}`)
    }
  }
  return [...new Set(problems)]
}

export function reportHeader(meta: ReportMeta, root: string | null = null): string {
  const form = formLabel(root, meta.form, FORMS)
  const kicker = [form, meta.date ? formatDate(meta.date) : ""].filter(Boolean).join(" · ")
  return [
    `<header class="wh-report-head">`,
    kicker ? `<p class="wh-kicker">${escapeHtml(kicker)}</p>` : "",
    `<h1>${escapeHtml(meta.title)}</h1>`,
    meta.summary ? `<p class="wh-dek">${escapeHtml(meta.summary)}</p>` : "",
    meta.author ? `<p class="wh-byline">${escapeHtml(meta.author)}</p>` : "",
    `</header>`,
  ].join("")
}

/** The kernel's own version, stamped into built reports. Empty outside the template checkout. */
let versionCache: string | undefined
function kernelVersion(): string {
  if (versionCache === undefined) {
    try {
      versionCache = String(
        (
          JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf-8")) as {
            version?: string
          }
        ).version ?? "",
      )
    } catch {
      versionCache = ""
    }
  }
  return versionCache
}

/**
 * Everything that goes on the page, without the page: styles, the report and its script, in the body of the
 * standalone file. `--fragment` writes this for a host that supplies its own page (an artifact host, a wiki).
 */
export function fragmentHtml(r: CompiledReport, now = new Date()): string {
  const css = reportCss() + (r.css ? `\n/* report style.css */\n${r.css}` : "")
  const body = inlineImages(r.body, r.dir)
  const version = kernelVersion()
  return `<div class="wh-standalone">
<style>${css}</style>
<main class="wh-report" id="top">
${reportHeader(r.meta, opsRoot(r.dir))}
<div class="prose wh-report-body">
${body}
</div>
<footer class="wh-report-foot"><p>Built ${escapeHtml(formatDate(localDate(now)))} from <code>${escapeHtml(basename(r.dir))}</code> with wheelhouse${version ? ` ${version}` : ""}.</p></footer>
</main>
${r.script ? `<script type="module">${r.script.replaceAll("</script", "<\\/script")}</script>\n` : ""}</div>
`
}

export function standaloneHtml(r: CompiledReport, now = new Date()): string {
  const css = reportCss() + (r.css ? `\n/* report style.css */\n${r.css}` : "")
  const body = inlineImages(r.body, r.dir)
  const version = kernelVersion()
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="generator" content="wheelhouse${version ? ` ${version}` : ""}">
<title>${escapeHtml(r.meta.title)}</title>
${r.meta.summary ? `<meta name="description" content="${escapeHtml(r.meta.summary)}">\n` : ""}<style>${css}</style>
</head>
<body class="wh-standalone">
<main class="wh-report" id="top">
${reportHeader(r.meta, opsRoot(r.dir))}
<div class="prose wh-report-body">
${body}
</div>
<footer class="wh-report-foot"><p>Built ${escapeHtml(formatDate(localDate(now)))} from <code>${escapeHtml(basename(r.dir))}</code> with wheelhouse${version ? ` ${version}` : ""}.</p></footer>
</main>
${r.script ? `<script type="module">${r.script.replaceAll("</script", "<\\/script")}</script>\n` : ""}</body>
</html>
`
}

/** A self-contained report stays under this: past it, an artifact host will not show it whole. */
export const MAX_REPORT = 4_500_000

export interface BuildResult {
  file: string
  written: boolean
  checks: Check[]
  problems: string[]
  bytes: number
}

export async function buildReport(
  dirArg: string,
  opts: { check?: boolean; now?: Date } = {},
): Promise<BuildResult> {
  const dir = resolve(dirArg)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ReportError(`${dirArg}: not a folder`)
  const r = await compileReport(dir)
  const html = standaloneHtml(r, opts.now)
  const problems = checkLinks(r.body, dir)
  const file = join(dir, "report.html")
  if (opts.check) return { file, written: false, checks: r.checks, problems, bytes: html.length }
  if (Buffer.byteLength(html) > MAX_REPORT)
    throw new ReportError(
      `the self-contained report would be ${formatBytes(Buffer.byteLength(html))}; it stays under ${formatBytes(MAX_REPORT)} — load data from evidence files instead of inlining it`,
    )
  writeFileSync(file, html)
  return { file, written: true, checks: r.checks, problems, bytes: Buffer.byteLength(html) }
}
