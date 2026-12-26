// The site's settings: `site:` in config.yaml with config.local.yaml layered on top, and the ops repo's name.

import { existsSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"

/** A record kind this ops repo adds to the site's three (digests, audits...): a folder under records/ with its
 * own main file, rendered as its own section. `series`: dated entries, an archive paged newest-first.
 * `facets`: front-matter keys shown as chips. `per`: the index groups by this key. */
export interface KindSpec {
  name: string
  folder: string
  main: string
  label: string
  plural: string
  series: boolean
  per: string
  facets: string[]
}

/** A family of reports this ops repo declares (`reports.forms` in config.yaml): a daily digest, a weekly audit.
 * Each is a report (report.mdx, built like any other) whose `form:` names it. `series`: dated entries, shown as an
 * archive newest first. `per`: grouped by this front-matter key. `facets`: front-matter keys shown as chips.
 * `folder`: where the family's own index lives under reports/ (from the plural). */
export interface ReportForm {
  name: string
  label: string
  plural: string
  folder: string
  series: boolean
  per: string
  facets: string[]
}

export interface SiteConfig {
  title: string
  description: string
  repoUrl: string
  kinds: KindSpec[]
  /** Report families (`reports.forms`), in the order config.yaml lists them. */
  forms: ReportForm[]
  /** The tracker a record's `issue:` (or `jira:`) key links to, e.g. https://acme.atlassian.net/browse. */
  issueUrl: string
  dormantDays: number
  /** Lines that mean "no conclusion yet" in this ops repo's own wording; template text never counts. */
  notConcluded: string[]
  /** The records branch (`records.branch`, default records): the deploy workflow runs on pushes to it. */
  recordsBranch: string
}

type Map = Record<string, unknown>

function readYaml(path: string): Map {
  if (!existsSync(path)) return {}
  const parsed = Bun.YAML.parse(readFileSync(path, "utf-8").replaceAll("\r\n", "\n"))
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Map) : {}
}

function merge(base: Map, over: Map): Map {
  const out: Map = { ...base }
  for (const [k, v] of Object.entries(over)) {
    const b = out[k]
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)
        ? merge(b as Map, v as Map)
        : v
  }
  return out
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

function parseKinds(raw: unknown): KindSpec[] {
  if (!Array.isArray(raw)) return []
  const out: KindSpec[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    const e = entry as Record<string, unknown>
    const name = str(e.name).toLowerCase()
    const folder = str(e.folder)
    const main = str(e.main)
    if (
      !/^[a-z][a-z0-9-]{0,30}$/.test(name) ||
      !/^[a-z0-9._-]+$/i.test(folder) ||
      !/^[a-z0-9._-]+$/i.test(main)
    )
      continue
    if (["investigation", "workstream", "report"].includes(name)) continue
    out.push({
      name,
      folder,
      main,
      label: str(e.label) || `${name.charAt(0).toUpperCase()}${name.slice(1)}`,
      plural: str(e.plural) || str(e.label) || `${name.charAt(0).toUpperCase()}${name.slice(1)}s`,
      series: e.series === true,
      per: str(e.per),
      facets: Array.isArray(e.facets) ? e.facets.map(str).filter(Boolean) : [],
    })
  }
  return out
}

const BUILTIN_FORMS = new Set([
  "memo",
  "decision",
  "narrative",
  "explainer",
  "census",
  "before-after",
  "design",
  "itinerary",
  "free",
])

export function parseForms(raw: unknown): ReportForm[] {
  if (!Array.isArray(raw)) return []
  const out: ReportForm[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    const e = entry as Record<string, unknown>
    const name = str(e.name).toLowerCase()
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || BUILTIN_FORMS.has(name)) continue
    if (out.some((f) => f.name === name)) continue
    const label = str(e.label) || `${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll("-", " ")}`
    const plural = str(e.plural) || `${label}s`
    const folder = plural
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "")
    out.push({
      name,
      label,
      plural,
      // A family's index sits at reports/<folder>/; a report folder always starts with a date, so they never meet.
      folder: /^\d/.test(folder) || !folder ? `f-${name}` : folder,
      series: e.series === true,
      per: str(e.per),
      facets: Array.isArray(e.facets) ? e.facets.map(str).filter(Boolean) : [],
    })
  }
  return out
}

/** config.yaml with config.local.yaml on top: the merged map, for readers that need more than the site keys. */
export function readConfig(root: string): Record<string, unknown> {
  return merge(readYaml(join(root, "config.yaml")), readYaml(join(root, "config.local.yaml")))
}

export function loadConfig(root: string): SiteConfig {
  const config = merge(readYaml(join(root, "config.yaml")), readYaml(join(root, "config.local.yaml")))
  const ops = readYaml(join(root, "ops.yaml"))
  const site = (config.site ?? {}) as Map
  const records = (config.records ?? {}) as Map
  const reports = (config.reports ?? {}) as Map
  const days = Number(records.dormant_after_days)
  return {
    title: str(site.title) || str(ops.name) || basename(resolve(root)),
    description: str(site.description),
    repoUrl: str(site.repo_url).replace(/\/+$/, ""),
    issueUrl: str(site.issue_url).replace(/\/+$/, ""),
    kinds: parseKinds(site.kinds),
    forms: parseForms(reports.forms),
    dormantDays: Number.isFinite(days) && days > 0 ? days : 14,
    notConcluded: Array.isArray(site.not_concluded)
      ? site.not_concluded
          .map(String)
          .map((x) => x.trim())
          .filter(Boolean)
      : str(site.not_concluded)
        ? [str(site.not_concluded)]
        : [],
    recordsBranch: /^[\w./-]+$/.test(str(records.branch)) ? str(records.branch) : "records",
  }
}
