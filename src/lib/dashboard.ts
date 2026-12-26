// Everything the UI shows, in one JSON object: `wh dashboard --json`. The UI never reads files itself.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import * as checkouts from "./checkouts.ts"
import { tryOps } from "./config.ts"
import * as doctor from "./doctor.ts"
import * as manual from "./manual.ts"
import { cacheDir } from "./paths.ts"
import * as recipes from "./recipes.ts"
import * as records from "./records.ts"
import * as signals from "./signals.ts"
import * as skills from "./skills.ts"
import * as skillindex from "./skillindex.ts"

/** At most `max` characters, cut at a word and marked with "…" when anything was left out. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`
}

export interface DashboardRecord {
  /** Recipes only: the schedule and enabled state that apply on this machine. */
  recipe?: { enabled: boolean; schedule: string }
  dir: string
  path: string
  main: string
  latestSession: string | null
  kind: string
  slug: string
  title: string
  status: string
  last: string
  idle: number
  dormant: boolean
  next: string
  summary: string
  shared: boolean
  authors: string[]
  worktrees: string[]
}

/** One row of the Skills pane. `where`: how to read it when it is not on disk (a url: repo's skill). */
export interface SkillRow {
  name: string
  scope: string
  source: skills.Skill["source"]
  dir: string
  description: string
  problems: string[]
  provides: string[]
  requires: string[]
  where?: string
}

/** The checkouts of the last dashboard built for `root`, and when their git state was read; null when there is none. */
function keptCheckouts(root: string): { at: string; list: checkouts.Checkout[] } | null {
  try {
    const kept = JSON.parse(readFileSync(cacheFile(root), "utf-8")) as {
      root?: string
      generatedAt?: string
      checkoutsAt?: string
      checkouts?: checkouts.Checkout[]
    }
    if (kept.root !== root || !Array.isArray(kept.checkouts)) return null
    return { at: kept.checkoutsAt ?? kept.generatedAt ?? "", list: kept.checkouts }
  } catch {
    return null
  }
}

/**
 * `quick`: reuse the git state of the checkouts from the last build instead of running `git status` in every one
 * (seconds with many worktrees of a large repo); everything else is read afresh. Without a last build it reads them.
 */
export async function build(root: string, opts: { quick?: boolean } = {}) {
  const cfg = tryOps(root)
  const kept = opts.quick ? keptCheckouts(root) : null
  const checkoutsAt = kept?.at ?? new Date().toISOString()
  const checkoutList = kept?.list ?? (await checkouts.list(root, cfg))
  const dormantDays = cfg?.num("records.dormant_after_days", 14) ?? 14
  const recs: DashboardRecord[] = records
    .allRecords(root)
    .map((r) => ({
      ...(r.kind === "recipe"
        ? {
            recipe: {
              enabled: recipes.enabledOf(cfg, r),
              schedule: String(cfg?.get(`recipes.${r.slug}.schedule`) ?? r.meta.schedule ?? "manual"),
            },
          }
        : {}),
      dir: r.rel(root),
      path: r.dir,
      main: r.main,
      latestSession: r.sessions().at(-1) ?? null,
      kind: r.kind,
      slug: r.slug,
      title: r.title,
      status: r.status,
      last: r.lastActivity(),
      idle: r.daysIdle(),
      dormant: (r.status === "open" || r.status === "paused") && r.daysIdle() >= dormantDays,
      next: r.nextStep(),
      summary: String(r.meta.summary ?? ""),
      shared: r.shared,
      authors: r.authors(),
      worktrees: Array.isArray(r.meta.worktrees) ? r.meta.worktrees.map(String) : [],
    }))
    .toSorted((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0))
  let notes: string[] = []
  try {
    notes = JSON.parse(readFileSync(join(cacheDir(root), "notes.json"), "utf-8"))
  } catch {
    notes = []
  }
  let skillList: skills.Skill[] = []
  let registry: skills.RegistryStatus[] = []
  try {
    skillList = skills.discover(root, cfg)
    registry = existsSync(join(root, "skills.yaml")) ? skills.registryStatus(root) : []
  } catch {
    // a broken skills.yaml shows up in doctor
  }
  // url: repos' skills come from the skill index (discover reads only folders on disk: path: repos).
  const indexed: { name: string; repo: string; description: string; dir: string; where: string }[] = []
  if (cfg) {
    const index = skillindex.load(root)
    for (const s of skillindex.allSkills(index)) {
      const repo = cfg.repos.find((r) => r.name === s.repo)
      if (!repo || repo.kind !== "url" || repo.name === cfg.name) continue
      const where = skillindex.whereToRead(root, cfg, s, index)
      const onDisk = where.startsWith("wt/") ? join(root, dirname(where)) : ""
      indexed.push({ name: s.name, repo: s.repo, description: s.description, dir: onDisk, where })
    }
  }
  const m = manual.read(root)
  return {
    generatedAt: new Date().toISOString(),
    root,
    ops: {
      name: cfg?.name ?? root.split(/[\\/]/).pop(),
      mode: cfg?.mode ?? "solo",
      version: cfg?.version ?? "",
      isOpsRepo: cfg?.isOpsRepo ?? false,
      source: String(cfg?.template.source ?? ""),
    },
    manual: { exists: m.exists, path: m.path, inShort: m.inShort, tools: m.tools },
    /** When the checkouts' git state was read: older than `generatedAt` after a quick build. */
    checkoutsAt,
    checkouts: checkoutList.map((c) => ({ ...c, age: checkouts.age(c.lastCommit) })),
    records: recs,
    signals: signals.clusters(root, false),
    skills: [
      ...skillList.map((s): SkillRow => ({
        name: s.name,
        scope: s.scope,
        source: s.source,
        dir: s.dir,
        description: clip(s.description, 200),
        problems: s.problems,
        provides: s.meta.provides,
        requires: s.meta.requires,
      })),
      ...indexed.map((s): SkillRow => ({
        name: s.name,
        scope: `repo:${s.repo}`,
        source: "repo",
        dir: s.dir,
        description: clip(s.description, 200),
        problems: [] as string[],
        provides: [] as string[],
        requires: [] as string[],
        where: s.where,
      })),
    ],
    registry: registry.map((r) => ({ name: r.name, from: r.entry.from, state: r.state, detail: r.detail })),
    duplicates: skills.duplicates(skillList),
    doctor: doctor.cached(root),
    notes,
  }
}

export type Dashboard = Awaited<ReturnType<typeof build>>

/** The last dashboard built, kept so `wh ui` can draw at once and refresh behind it. */
export const cacheFile = (root: string) => join(cacheDir(root), "dashboard.json")

/** Build the dashboard and keep a copy in `cacheFile`; a failed write never fails the build. */
export async function buildAndCache(root: string, opts: { quick?: boolean } = {}): Promise<Dashboard> {
  const d = await build(root, opts)
  try {
    const f = cacheFile(root)
    writeFileSync(`${f}.tmp`, JSON.stringify(d))
    renameSync(`${f}.tmp`, f)
  } catch {
    // the UI then waits for the next build
  }
  return d
}

/** The kept dashboard as JSON text, or null when there is none for this ops repo. */
export function cachedText(root: string): string | null {
  try {
    const text = readFileSync(cacheFile(root), "utf-8")
    return (JSON.parse(text) as { root?: string }).root === root ? text : null
  } catch {
    return null
  }
}
