// The command line: build, serve and set up the site; create, build and screenshot reports.
// Exit codes: 0 ok, 1 failed, 2 usage error.

import { existsSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { ReportError, buildReport, checkReport, compileReport, fragmentHtml } from "./report/build.tsx"
import { DataError } from "./report/data.ts"
import { newReport } from "./report/new.ts"
import { shoot } from "./report/shot.ts"
import { buildSite } from "./site/build.tsx"
import { serveSite } from "./site/serve.ts"
import { setupSite } from "./site/setup.ts"
import { SiteError, UsageError, formatBytes, parseArgs, plural } from "./util.ts"

export const USAGE = `usage: bun site/src/cli.ts <command>

site
  build --root <ops repo> --out <dir> [--private] [--base /prefix/]
                      build the static site of shared records (--private: every record, for a local look)
  serve --root <ops repo> [--port 4321] [--private]
                      build, serve on localhost and rebuild when records change
  setup --root <ops repo> --host github-pages|static
                      write the deploy workflow (github-pages) or print how to publish anywhere (static)

reports
  report new --root <ops repo> <slug> --title "..." --form <form> [--record <dir>]
                      create records/reports/<date>-<slug>/ (forms: memo decision narrative explainer census
                      before-after design itinerary free)
  report build <report dir> [--check] [--fragment <file>]
                      write one self-contained report.html (--check: data checks and links, writes nothing)
  report check <report dir>... | --all --root <ops repo> [--json]
                      compile each report, run its data checks, check its links: fast (no diagrams drawn),
                      nothing written. Exit 1 when one does not build
  report shot <report dir|file.html> [--out <dir>] [--width 1280] [--dark]
                      full-page screenshots at desktop and phone width, for review

Exit codes: 0 ok, 1 failed, 2 usage error.`

function need(flags: Record<string, string | true>, name: string): string {
  const v = flags[name]
  if (typeof v !== "string" || !v) throw new UsageError(`--${name} is required`)
  return v
}

const optional = (flags: Record<string, string | true>, name: string) => {
  const v = flags[name]
  return typeof v === "string" ? v : undefined
}

function checkFlags(flags: Record<string, string | true>, allowed: string[]) {
  for (const k of Object.keys(flags)) if (!allowed.includes(k)) throw new UsageError(`unknown flag --${k}`)
}

async function run(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(USAGE)
    return cmd ? 0 : 2
  }
  switch (cmd) {
    case "build": {
      const { positional, flags } = parseArgs(rest, ["private"])
      checkFlags(flags, ["root", "out", "private", "base"])
      if (positional.length) throw new UsageError(`unexpected argument ${positional[0]}`)
      const r = await buildSite({
        root: resolve(optional(flags, "root") ?? "."),
        out: resolve(need(flags, "out")),
        private: flags.private === true,
        base: optional(flags, "base"),
      })
      for (const w of r.warnings) console.error(`warning: ${w}`)
      for (const e of r.errors) console.error(`error: ${e}`)
      const left = r.leftOut ? `, ${r.leftOut} private left out` : ""
      console.log(
        `built ${plural(r.pages, "page")} for ${plural(r.records, "record")}${left}, ${plural(r.evidence, "evidence file")} → ${r.out}`,
      )
      return r.errors.length ? 1 : 0
    }
    case "serve": {
      const { positional, flags } = parseArgs(rest, ["private"])
      checkFlags(flags, ["root", "port", "private"])
      if (positional.length) throw new UsageError(`unexpected argument ${positional[0]}`)
      const port = Number(optional(flags, "port") ?? 4321)
      if (!Number.isInteger(port) || port < 0 || port > 65_535)
        throw new UsageError("--port must be a port number")
      await serveSite({
        root: resolve(optional(flags, "root") ?? "."),
        port,
        private: flags.private === true,
      })
      return 0
    }
    case "setup": {
      const { positional, flags } = parseArgs(rest)
      checkFlags(flags, ["root", "host"])
      if (positional.length) throw new UsageError(`unexpected argument ${positional[0]}`)
      const host = need(flags, "host")
      if (host !== "github-pages" && host !== "static")
        throw new UsageError("--host must be github-pages or static")
      console.log(setupSite(resolve(optional(flags, "root") ?? "."), host))
      return 0
    }
    case "report": {
      return runReport(rest)
    }
    default: {
      throw new UsageError(`unknown command ${cmd}`)
    }
  }
}

async function runReport(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv
  switch (sub) {
    case "new": {
      const { positional, flags } = parseArgs(rest)
      checkFlags(flags, ["root", "title", "form", "record"])
      const [slug, extra] = positional
      if (!slug) throw new UsageError("report new needs a slug")
      if (extra) throw new UsageError(`unexpected argument ${extra}`)
      const root = resolve(optional(flags, "root") ?? ".")
      const r = await newReport(root, slug, {
        title: need(flags, "title"),
        form: optional(flags, "form") ?? "free",
        record: optional(flags, "record"),
      })
      console.log(`created ${r.dir}`)
      for (const f of r.files) console.log(`  ${f}`)
      return 0
    }
    case "build": {
      const { positional, flags } = parseArgs(rest, ["check"])
      checkFlags(flags, ["check", "fragment"])
      const [dir, extra] = positional
      if (!dir) throw new UsageError("report build needs a report folder")
      if (extra) throw new UsageError(`unexpected argument ${extra}`)
      if (flags.fragment !== undefined) {
        const r = await compileReport(resolve(dir))
        const file = resolve(String(flags.fragment))
        writeFileSync(file, fragmentHtml(r))
        console.log(`wrote the fragment (styles, report and script; no page) → ${file}`)
        return 0
      }
      const r = await buildReport(dir, { check: flags.check === true })
      const passed = r.checks.filter((c) => c.ok).length
      if (r.checks.length) console.log(`${plural(passed, "data check")} passed`)
      if (flags.check) {
        for (const p of r.problems) console.error(`error: ${p}`)
        if (r.problems.length) return 1
        console.log("ok: builds, data checks pass, links and anchors resolve")
        return 0
      }
      for (const p of r.problems) console.error(`warning: ${p}`)
      console.log(`wrote ${r.file} (${formatBytes(r.bytes)})`)
      return 0
    }
    case "check": {
      const { positional, flags } = parseArgs(rest, ["all", "json"])
      checkFlags(flags, ["all", "json", "root"])
      const root = resolve(optional(flags, "root") ?? ".")
      let dirs = positional.map((d) => resolve(d))
      if (flags.all) {
        const base = join(root, "records", "reports")
        dirs = existsSync(base)
          ? readdirSync(base)
              .toSorted()
              .map((n) => join(base, n))
              .filter((d) => existsSync(join(d, "report.mdx")))
          : []
      }
      if (!dirs.length && !flags.all)
        throw new UsageError("report check needs report folders, or --all --root <ops repo>")
      const results = []
      for (const d of dirs) results.push(await checkReport(d))
      if (flags.json) console.log(JSON.stringify(results))
      else {
        for (const r of results) {
          const name = relative(root, r.dir) || r.dir
          if (r.ok) console.log(`ok     ${name}${r.checks ? ` (${plural(r.checks, "data check")})` : ""}`)
          else console.log(`error  ${name}\n       ${(r.error ?? "").split("\n").join("\n       ")}`)
          for (const w of r.warnings) console.log(`       warning: ${w}`)
        }
        const bad = results.filter((r) => !r.ok).length
        console.log(
          bad
            ? `${bad} of ${plural(results.length, "report")} ${bad === 1 ? "does" : "do"} not build`
            : results.length === 1
              ? "the report builds"
              : `all ${results.length} reports build`,
        )
      }
      return results.some((r) => !r.ok) ? 1 : 0
    }
    case "shot": {
      const { positional, flags } = parseArgs(rest, ["dark"])
      checkFlags(flags, ["out", "width", "dark"])
      const [target, extra] = positional
      if (!target) throw new UsageError("report shot needs a report folder or an HTML file")
      if (extra) throw new UsageError(`unexpected argument ${extra}`)
      const width = optional(flags, "width") ? Number(optional(flags, "width")) : undefined
      if (width != null && !(Number.isInteger(width) && width >= 200 && width <= 4000))
        throw new UsageError("--width must be a number of pixels (200-4000)")
      const r = await shoot(target, { out: optional(flags, "out"), width, dark: flags.dark === true })
      for (const s of r.shots) console.log(s.path)
      return 0
    }
    default: {
      throw new UsageError(
        sub ? `unknown report command ${sub}` : "report needs a command: new, build, check or shot",
      )
    }
  }
}

export async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv)
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`site: ${error.message}\n\n${USAGE}`)
      return 2
    }
    if (error instanceof DataError || error instanceof ReportError || error instanceof SiteError) {
      console.error(`site: ${error.message}`)
      return 1
    }
    console.error(`site: ${(error as Error).stack ?? String(error)}`)
    return 1
  }
}
