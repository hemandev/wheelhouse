// The skill index: every skill in every repo of repos.yaml and repos.local.yaml, and the ones a prompt likely needs.
//
//   where      `path:` repos from their folder; mirrored `url:` repos from the mirror's default branch (no
//              worktree needed); `clone: on-request` repos not mirrored yet from a shallow, blobless copy of their
//              skill folders only (stateDir/skill-sources), fetched once a day at most
//   file       .cache/skills.index.json, gitignored: per machine, like the mirrors and repos.local.yaml it reads.
//              A sandbox has no mirrors: its host may put one there (the hook reads it if it is there)
//   refresh    `wh sync` (mirrors just fetched; on-request repos once a day); session start when a repo was
//              added or removed (in the background); doctor says when either file is behind
//   suggest    the prompt hook's "Likely skills": keyword scoring over each skill's name, description and quoted
//              trigger phrases, its "do not use" phrases against it; offline, no model, at most 3
//
// The ops repo's own skills are not in it: the harness lists them already.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Ops, Repo } from "./config.ts"
import * as git from "./git.ts"
import * as paths from "./paths.ts"
import * as sandbox from "./sandbox.ts"
import * as worktrees from "./worktrees.ts"
import { splitFrontMatter } from "./yaml.ts"

export const INDEX_FILE = "skills.index.json"
export const INDEX_VERSION = 1
/** On-request repos not mirrored are fetched at most this often. */
export const FETCH_EVERY_MS = 24 * 60 * 60 * 1000
const DESCRIPTION_CAP = 400
const SKILL_DIRS = [".agents/skills", ".claude/skills"]

export interface IndexedSkill {
  repo: string
  name: string
  description: string
  /** The skill's folder inside its repo, e.g. `.agents/skills/client-observability`. */
  path: string
}

export interface IndexedRepo {
  /** Where it was read: its folder, its mirror, or a fetched copy of its skill folders. */
  from: "path" | "mirror" | "fetch"
  /** The commit read (null for a `path:` repo's working tree). */
  commit: string | null
  /** The branch read (url repos). */
  branch: string | null
  at: string
  skills: IndexedSkill[]
  /** Why it could not be read this time (its last skills are kept). */
  error?: string
}

export interface SkillIndex {
  version: number
  repos: Record<string, IndexedRepo>
}

export const cacheFile = (root: string) => join(paths.cacheDir(root), INDEX_FILE)

function empty(): SkillIndex {
  return { version: INDEX_VERSION, repos: {} }
}

export function readIndex(file: string): SkillIndex | null {
  try {
    const data = JSON.parse(readFileSync(file, "utf-8"))
    if (!data || typeof data !== "object" || typeof data.repos !== "object") return null
    return { version: Number(data.version) || INDEX_VERSION, repos: data.repos }
  } catch {
    return null
  }
}

/** This machine's index, or null when none was built yet. */
export function load(root: string): SkillIndex | null {
  return readIndex(cacheFile(root))
}

function writeIndex(file: string, index: SkillIndex) {
  mkdirSync(dirname(file), { recursive: true })
  const repos: Record<string, IndexedRepo> = {}
  for (const name of Object.keys(index.repos).toSorted()) repos[name] = index.repos[name] as IndexedRepo
  writeFileSync(file, `${JSON.stringify({ version: INDEX_VERSION, repos }, null, 1)}\n`)
}

/** A SKILL.md's name and description, or null when it has no usable front matter. */
export function parseSkillText(text: string, folder: string): { name: string; description: string } | null {
  try {
    const meta = splitFrontMatter(text.replaceAll("\r\n", "\n")).meta
    const description = String(meta.description ?? "")
      .replaceAll(/\s+/g, " ")
      .trim()
    if (!description) return null
    return { name: String(meta.name ?? folder), description: description.slice(0, DESCRIPTION_CAP) }
  } catch {
    return null
  }
}

const skillPathOf = (file: string) => {
  const m = /^(\.(?:agents|claude)\/skills\/([^/]+))\/SKILL\.md$/.exec(file)
  return m ? { dir: m[1] as string, folder: m[2] as string } : null
}

/** The skills in a folder on disk (a `path:` repo, or a standing worktree). */
function readFolder(repo: string, base: string): IndexedSkill[] {
  const out: IndexedSkill[] = []
  for (const rel of SKILL_DIRS) {
    const dir = join(base, rel)
    if (!existsSync(dir)) continue
    for (const folder of readdirSync(dir).toSorted()) {
      const file = join(dir, folder, "SKILL.md")
      if (!existsSync(file)) continue
      const parsed = parseSkillText(readFileSync(file, "utf-8"), folder)
      if (parsed) out.push({ repo, ...parsed, path: `${rel}/${folder}` })
    }
  }
  return dedupe(out)
}

/** A skill in both .agents/skills and .claude/skills (often a link) counts once. */
function dedupe(list: IndexedSkill[]): IndexedSkill[] {
  const seen = new Set<string>()
  return list.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
}

/** The skills at `rev` of a git repository (a mirror or a fetched copy). */
async function readRev(repo: string, gitDir: string, rev: string, url?: string): Promise<IndexedSkill[]> {
  const r = await git.run(["ls-tree", "-r", "--name-only", rev, "--", ...SKILL_DIRS], gitDir, {
    check: false,
  })
  const out: IndexedSkill[] = []
  for (const file of r.stdout.split("\n").filter(Boolean)) {
    const at = skillPathOf(file)
    if (!at) continue
    // A blobless copy fetches the blob on demand, which may need the remote's login.
    const show = url
      ? await git.remote(["show", `${rev}:${file}`], gitDir, url, { check: false, timeoutMs: 120_000 })
      : await git.run(["show", `${rev}:${file}`], gitDir, { check: false })
    if (show.code !== 0) continue
    const parsed = parseSkillText(show.stdout, at.folder)
    if (parsed) out.push({ repo, ...parsed, path: at.dir })
  }
  return dedupe(out)
}

const fetchDir = (repo: Repo) =>
  join(paths.stateDir(), "skill-sources", `${worktrees.mirrorKey(repo.url ?? repo.name)}.git`)

/** A url repo with no mirror: a shallow, blobless copy, fetched again when `fetch` (its skill files only are read). */
async function fetched(repo: Repo, fetch: boolean): Promise<{ dir: string; rev: string } | null> {
  const url = repo.url as string
  const dir = fetchDir(repo)
  if (!existsSync(join(dir, "HEAD"))) {
    if (!fetch) return null
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dirname(dir), { recursive: true })
    await git.remote(
      ["clone", "--bare", "--quiet", "--depth", "1", "--filter=blob:none", "--no-tags", url, dir],
      dirname(dir),
      url,
      { timeoutMs: 600_000 },
    )
  } else if (fetch) {
    const branch = repo.defaultBranch ?? "HEAD"
    await git.remote(
      [
        "fetch",
        "--quiet",
        "--depth",
        "1",
        "--filter=blob:none",
        "--no-tags",
        "origin",
        `+${branch}:refs/heads/indexed`,
      ],
      dir,
      url,
      { timeoutMs: 600_000 },
    )
  }
  const indexed = await git.run(["rev-parse", "--verify", "--quiet", "refs/heads/indexed"], dir, {
    check: false,
  })
  return { dir, rev: indexed.code === 0 ? "refs/heads/indexed" : "HEAD" }
}

/** One repo's skills, read where it can be: its folder, its mirror, or a fetched copy (only when `fetch`). */
export async function indexRepo(
  repo: Repo,
  opts: { fetch?: boolean; previous?: IndexedRepo; now?: Date } = {},
): Promise<IndexedRepo | null> {
  const at = (opts.now ?? new Date()).toISOString()
  if (repo.kind === "path" && repo.path) {
    if (!existsSync(repo.path)) return opts.previous ?? null
    return { from: "path", commit: null, branch: null, at, skills: readFolder(repo.name, repo.path) }
  }
  if (!repo.url) return null
  try {
    if (worktrees.mirrored(repo)) {
      const mirror = worktrees.mirrorDir(repo)
      const branch = await worktrees.defaultBranch(repo, mirror)
      const head = await git.run(["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`], mirror)
      const commit = head.stdout.trim()
      if (opts.previous?.commit === commit && opts.previous.from === "mirror" && !opts.previous.error)
        return { ...opts.previous, at }
      return { from: "mirror", commit, branch, at, skills: await readRev(repo.name, mirror, commit) }
    }
    const fresh =
      opts.fetch === true &&
      !(opts.previous?.from === "fetch" && Date.now() - Date.parse(opts.previous.at) < FETCH_EVERY_MS)
    const copy = await fetched(repo, fresh)
    if (!copy) return opts.previous ?? null
    const commit = (await git.run(["rev-parse", "--verify", `${copy.rev}^{commit}`], copy.dir)).stdout.trim()
    if (opts.previous?.commit === commit && !opts.previous.error) return opts.previous
    return {
      from: "fetch",
      commit,
      branch: repo.defaultBranch,
      at,
      skills: await readRev(repo.name, copy.dir, copy.rev, repo.url),
    }
  } catch (error) {
    const message = (error as Error).message.slice(0, 300)
    return opts.previous
      ? { ...opts.previous, error: message }
      : { from: "fetch", commit: null, branch: null, at, skills: [], error: message }
  }
}

export interface RefreshResult {
  repos: number
  skills: number
  added: string[]
  removed: string[]
  failed: { repo: string; error: string }[]
}

/**
 * Refresh this machine's index: every repo in the config (or only `only`), read where it can be; on-request repos
 * with no mirror are fetched only when `fetch`. Repos no longer in the config are dropped. Nothing here runs in a
 * sandbox (no mirrors there).
 */
export async function refresh(
  root: string,
  cfg: Ops,
  opts: { fetch?: boolean; only?: string[]; now?: Date } = {},
): Promise<RefreshResult> {
  if (sandbox.on())
    throw new Error(
      "no skill indexing in a sandbox (no mirrors): its host may provide .cache/skills.index.json",
    )
  const before = readIndex(cacheFile(root)) ?? empty()
  const next = empty()
  const names = new Set(cfg.repos.map((r) => r.name))
  const result: RefreshResult = { repos: 0, skills: 0, added: [], removed: [], failed: [] }
  for (const name of Object.keys(before.repos)) if (!names.has(name)) result.removed.push(name)
  const queue = cfg.repos.filter((r) => !opts.only?.length || opts.only.includes(r.name))
  for (const r of cfg.repos)
    if (opts.only?.length && !opts.only.includes(r.name) && before.repos[r.name])
      next.repos[r.name] = before.repos[r.name] as IndexedRepo
  await pool(queue, 4, async (repo) => {
    const previous = before.repos[repo.name]
    const entry = await indexRepo(repo, { fetch: opts.fetch, previous, now: opts.now })
    if (!entry) return
    if (!previous) result.added.push(repo.name)
    if (entry.error) result.failed.push({ repo: repo.name, error: entry.error })
    next.repos[repo.name] = entry
  })
  writeIndex(cacheFile(root), next)
  result.repos = Object.keys(next.repos).length
  result.skills = Object.values(next.repos).reduce((n, r) => n + r.skills.length, 0)
  result.added.sort()
  result.removed.sort()
  return result
}

async function pool<T>(items: T[], max: number, fn: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(max, items.length) }, async () => {
      for (;;) {
        const item = items[next++]
        if (item === undefined) return
        await fn(item)
      }
    }),
  )
}

export interface Staleness {
  /** Repos in the config the index has never read. */
  missing: string[]
  /** Repos the index has that the config no longer names. */
  extra: string[]
}

/** How far the index is from the config: what doctor and session start look at. Offline. */
export function staleness(root: string, cfg: Ops): Staleness {
  const have = readIndex(cacheFile(root)) ?? empty()
  const names = cfg.repos.map((r) => r.name)
  return {
    missing: names.filter((n) => !have.repos[n]),
    extra: Object.keys(have.repos).filter((n) => !names.includes(n)),
  }
}

/** A `path:` repo's skills (read from disk, no commit to compare) count as old after this. */
export const PATH_STALE_MS = 24 * 60 * 60 * 1000

export interface Freshness extends Staleness {
  /** Mirrored repos whose mirror has moved since the index read it. */
  behind: string[]
  /** Repos read too long ago: a `path:` repo after a day, a fetched on-request repo after two. */
  old: string[]
  /** Repos the last read failed for (their earlier skills are kept). */
  failed: string[]
}

/** Whether the index is up to date with the mirrors and the map: local git only, no network. */
export async function freshness(root: string, cfg: Ops, now = Date.now()): Promise<Freshness> {
  const index = readIndex(cacheFile(root)) ?? empty()
  const out: Freshness = { ...staleness(root, cfg), behind: [], old: [], failed: [] }
  for (const repo of cfg.repos) {
    const entry = index.repos[repo.name]
    if (!entry) continue
    if (entry.error) out.failed.push(repo.name)
    const age = now - Date.parse(entry.at)
    if (repo.kind === "path") {
      if (age > PATH_STALE_MS) out.old.push(repo.name)
    } else if (repo.url && worktrees.mirrored(repo)) {
      try {
        const mirror = worktrees.mirrorDir(repo)
        const branch = entry.branch ?? (await worktrees.defaultBranch(repo, mirror))
        const head = await git.run(
          ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`],
          mirror,
          {
            check: false,
          },
        )
        if (entry.from !== "mirror" || (head.code === 0 && head.stdout.trim() !== entry.commit))
          out.behind.push(repo.name)
      } catch {
        // a mirror doctor cannot read is reported in its repos section
      }
    } else if (age > 2 * FETCH_EVERY_MS) out.old.push(repo.name)
  }
  return out
}

/** Every indexed skill. */
export function allSkills(index: SkillIndex | null): IndexedSkill[] {
  return Object.values(index?.repos ?? {}).flatMap((r) => r.skills)
}

// ---- suggesting --------------------------------------------------------------------------------------------

const WORD = /[a-z0-9][a-z0-9-]*[a-z0-9]|[a-z0-9]{2,}/g
// Words every skill description uses: they say nothing about which skill fits.
const STOP = new Set(
  (
    "the and for with this that from what why how are can you all into repo where when use used uses using " +
    "skill skills user users asks ask wants want needs need any also like such its it's not don't does do " +
    "or of to in on a an is be by as at it if else other than only one two get set new make via per about " +
    "this these those there here them they their our we us i me my your should would will just then work"
  ).split(" "),
)

export function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3)
  if (w.length > 4 && w.endsWith("es") && !w.endsWith("ses")) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1)
  return w
}

export function words(text: string): string[] {
  const out: string[] = []
  for (const raw of text.toLowerCase().match(WORD) ?? []) {
    for (const part of [raw, ...(raw.includes("-") ? raw.split("-") : [])]) {
      if (part.length < 2 || STOP.has(part)) continue
      out.push(stem(part))
    }
  }
  return out
}

/** A description's quoted trigger phrases ("check the logs", 'error rate for X'). */
export function phrases(description: string): string[] {
  const out: string[] = []
  for (const m of description.matchAll(/["“']([^"”']{4,80})["”']/g)) {
    const p = (m[1] as string)
      .toLowerCase()
      .replaceAll(/<[^>]*>|\bx\b|\.{3}|…/g, " ")
      .replaceAll(/\s+/g, " ")
      .trim()
    if (p.split(" ").length >= 2 || p.length >= 6) out.push(p)
  }
  return out
}

/** The description split into what it is for and what it is not for ("Do NOT use for …", "Not for …"). */
export function splitAvoid(description: string): { use: string; avoid: string } {
  const m = /\b(?:do not use|don't use|not for|never use)\b/i.exec(description)
  return m
    ? { use: description.slice(0, m.index), avoid: description.slice(m.index) }
    : { use: description, avoid: "" }
}

export interface Suggestion {
  skill: IndexedSkill
  score: number
  /** The words and phrases of the prompt it matched. */
  matched: string[]
}

/**
 * The skills a prompt most likely needs: words weighted by how rare they are across all skills (a word every skill
 * mentions says nothing), name words count double, a quoted trigger phrase found in the prompt counts most, words
 * of the skill's "do not use" part count against it, and the likely repo's skills get a small boost. Only clear
 * matches: a minimum score, at least two distinct hits, and within half of the best.
 */
export function suggest(
  index: SkillIndex | null,
  prompt: string,
  opts: { limit?: number; likelyRepo?: string | null; minScore?: number } = {},
): Suggestion[] {
  const all = allSkills(index)
  if (!all.length || !prompt.trim()) return []
  const lower = prompt.toLowerCase().replaceAll(/\s+/g, " ")
  const asked = new Set(words(prompt))
  if (!asked.size) return []
  // Document frequency: in how many skills each word appears.
  const docs = all.map((s) => {
    const { use, avoid } = splitAvoid(s.description)
    return {
      s,
      name: new Set(words(s.name)),
      use: new Set(words(use)),
      avoid: new Set(words(avoid)),
      phrases: phrases(use),
    }
  })
  const df = new Map<string, number>()
  for (const d of docs) for (const w of new Set([...d.name, ...d.use])) df.set(w, (df.get(w) ?? 0) + 1)
  const idf = (w: string) => Math.log(1 + docs.length / (df.get(w) ?? 1))
  const scored: Suggestion[] = []
  for (const d of docs) {
    let score = 0
    const matched: string[] = []
    for (const p of d.phrases)
      if (lower.includes(p)) {
        score += 3 + p.split(" ").length
        matched.push(`"${p}"`)
      }
    for (const w of asked) {
      if (d.name.has(w)) {
        score += 2 * idf(w)
        matched.push(w)
      } else if (d.use.has(w)) {
        score += idf(w)
        matched.push(w)
      } else if (d.avoid.has(w)) score -= idf(w)
    }
    if (opts.likelyRepo && d.s.repo === opts.likelyRepo && matched.length) score += 1
    const distinct = new Set(matched).size
    if (distinct >= 2 && score >= (opts.minScore ?? 5))
      scored.push({ skill: d.s, score, matched: [...new Set(matched)] })
  }
  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
  const best = scored[0]?.score ?? 0
  return scored.filter((s) => s.score >= best / 2).slice(0, opts.limit ?? 3)
}

/**
 * Where to read a suggested skill from here: a path on disk, or the command that gets it. Only the standing worktree
 * (the default branch the index read) counts: another worktree is someone's branch, with its own copy of the skill.
 */
export function whereToRead(
  root: string,
  cfg: Ops,
  s: IndexedSkill,
  index: SkillIndex | null = null,
): string {
  const repo = cfg.repos.find((r) => r.name === s.repo)
  const file = `${s.path}/SKILL.md`
  if (repo?.path) return paths.short(join(repo.path, file))
  const branches = [index?.repos[s.repo]?.branch, repo?.defaultBranch, "main", "master", "trunk"]
  const standing = branches.find(
    (b): b is string => Boolean(b) && existsSync(join(root, "wt", s.repo, b as string, file)),
  )
  if (standing) return `wt/${s.repo}/${standing}/${file}`
  if (sandbox.on()) return `wh repos sync ${s.repo} --path ${s.path}, then wt/${s.repo}/<branch>/${file}`
  return `wh repos show ${s.repo} ${file}`
}

/** The prompt hook's lines for these suggestions, or [] when there are none. */
export function suggestionLines(
  root: string,
  cfg: Ops,
  list: Suggestion[],
  index: SkillIndex | null = null,
): string[] {
  if (!list.length) return []
  return [
    "Likely skills in your repos (read the SKILL.md first if one fits the task; ignore if not):",
    ...list.map((x) => {
      const first = (x.skill.description.split(/(?<=[.!?])\s/)[0] ?? x.skill.description).slice(0, 140)
      return `  ${x.skill.repo}/${x.skill.name} — ${first} · ${whereToRead(root, cfg, x.skill, index)}`
    }),
  ]
}
