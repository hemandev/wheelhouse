// Fast clones: how url: repos are read in a sandbox (sandbox.ts), where there are no mirrors. Each worktree is a
// clone of its own at wt/<repo>/<slug>: depth 1, blobless (file contents come when read), single branch, no tags,
// detached, optionally sparse (--path). Read only: no branches, pushes or installs.
//
//   url        WHEELHOUSE_CLONE_URL, a template with {host} and {path} (owner/name, no .git), when clones go through
//              a proxy (e.g. https://relay.internal/s/github/{path}.git); else the repo's own url
//   new        at the default branch, a branch, a full SHA or pr/<N>, with a history window
//   standing   wt/<repo>/<default branch>, made on request (`wh repos sync <name>`), moved forward while clean
//   switch     the same clone to another ref, in place
//   deepen     more of HEAD's history: --since <Nd|Nw|Nm|Ny|YYYY-MM-DD> (up to 2 years), --commits N (up to 5000),
//              --all-history (lifts the caps; refused for a repo whose size_hint is 500 MB or more)
//   history    log, diff, show, owners and search read a clone that holds what they name; nothing fetches a commit
//              to answer (GIT_NO_LAZY_FETCH), and when no clone holds it the error names the deepen or switch to run
//
// The number of clones is capped by worktrees.max (10 when unset); standing ones do not count.

import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Ops, Repo } from "./config.ts"
import * as git from "./git.ts"
import * as paths from "./paths.ts"
import { WorktreeError, attach, parseId, readState, writeState, wtPath, wtRoot } from "./wtbase.ts"
import type { Worktree } from "./wtbase.ts"

export const MAX_COMMITS = 5000
export const MAX_DAYS = 730
export const LARGE_MB = 500
const DEFAULT_MAX = 10
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/
const FULL_SHA = /^[0-9a-f]{40}$/
const SLOW = ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=30"]
const NO_LAZY = { GIT_NO_LAZY_FETCH: "1" }
const TIMEOUT = 900_000

export interface History {
  since?: string
  commits?: number
  all?: boolean
}

// ---- where a clone comes from -------------------------------------------------------------------------------

/** host and owner/name of an https or ssh git URL. */
export function urlParts(url: string): { host: string; path: string } | null {
  const m =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(url.trim()) ??
    /^(?:[^@/]+@)?([^/:]+):(?!\d)(.+?)(?:\.git)?\/?$/.exec(url.trim())
  if (!m) return null
  const path = m[2] as string
  if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(path) || path.split("/").some((p) => p === ".." || p === "."))
    return null
  return { host: (m[1] as string).toLowerCase(), path }
}

/** Where wt/<repo>/* clones from: the WHEELHOUSE_CLONE_URL template filled in, else the repo's url. */
export function cloneUrl(repo: Repo): string {
  const url = repo.url ?? ""
  const template = process.env.WHEELHOUSE_CLONE_URL?.trim()
  if (!template) return url
  const parts = urlParts(url)
  if (!parts)
    throw new WorktreeError(`${repo.name}'s url (${url}) is not host/owner/name: it cannot be cloned here`)
  return template.replaceAll("{host}", parts.host).replaceAll("{path}", parts.path)
}

/** The URL with any credentials left out, for messages. */
const shown = (url: string) => url.replace(/\/\/[^@/]+@/, "//")

// ---- history windows ----------------------------------------------------------------------------------------

/** A size_hint ("1.4 GB", "300MB") in whole MB, or null. */
export function sizeMb(hint: string | null): number | null {
  const m = /^\s*([\d.]+)\s*([kmgt])?i?b?\s*$/i.exec(hint ?? "")
  if (!m) return null
  const n = Number(m[1])
  const unit = (m[2] ?? "m").toLowerCase()
  return Math.floor(n * ({ k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 }[unit] ?? 1))
}

/** --since as days back, a Unix time and a date, or null when it is not Nd, Nw, Nm, Ny or YYYY-MM-DD. */
export function parseSince(
  s: string,
  now = Date.now(),
): { days: number; epoch: number; date: string } | null {
  let epoch: number
  const rel = /^(\d{1,5})([dwmy])$/.exec(s)
  if (rel)
    epoch = Math.floor(now / 1000) - Number(rel[1]) * { d: 1, w: 7, m: 30, y: 365 }[rel[2] as "d"] * 86_400
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00Z`)
    if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) return null
    epoch = Math.floor(t / 1000)
  } else return null
  return {
    days: Math.floor((now / 1000 - epoch) / 86_400),
    epoch,
    date: new Date(epoch * 1000).toISOString().slice(0, 10),
  }
}

/** What GitHub answers instead of a deeper clone, for a repo on github.com. */
function ghHint(repo: Repo): string {
  const p = urlParts(repo.url ?? "")
  if (!p || p.host !== "github.com") return ""
  return ` Or ask GitHub: gh api repos/${p.path}/compare/<from>...<to>, gh api 'repos/${p.path}/commits?path=<path>&since=<YYYY-MM-DD>'.`
}

/** The clone or fetch options for a history window, checked against the caps. */
export function historyArgs(repo: Repo, h: History = {}): { args: string[]; label: string; epoch?: number } {
  if (h.since && h.commits) throw new WorktreeError("--since and --commits both say how far back: pick one")
  if (h.all) {
    const mb = sizeMb(repo.sizeHint)
    if (mb !== null && mb >= LARGE_MB)
      throw new WorktreeError(
        `${repo.name} is large (${repo.sizeHint}): its whole history does not come into the sandbox. Take a window (--since up to 2y, or --commits up to ${MAX_COMMITS}).${ghHint(repo)}`,
      )
  }
  if (h.commits !== undefined) {
    if (!Number.isInteger(h.commits) || h.commits < 1)
      throw new WorktreeError("--commits takes a whole number above 0")
    if (h.commits > MAX_COMMITS && !h.all)
      throw new WorktreeError(
        `--commits ${h.commits} is over the sandbox's cap of ${MAX_COMMITS}: --all-history lifts it.${ghHint(repo)}`,
      )
    return { args: ["--depth", String(h.commits)], label: `${h.commits} commits` }
  }
  if (h.since) {
    const s = parseSince(h.since)
    if (!s) throw new WorktreeError(`bad --since ${h.since}: Nd, Nw, Nm or Ny back, or YYYY-MM-DD`)
    if (s.days < 0) throw new WorktreeError(`--since ${h.since} is in the future`)
    if (s.days > MAX_DAYS && !h.all)
      throw new WorktreeError(
        `--since ${h.since} (${s.date}) is past the sandbox's cap of 2 years: --all-history lifts it.${ghHint(repo)}`,
      )
    return { args: [`--shallow-since=@${s.epoch}`], label: `since ${s.date}`, epoch: s.epoch }
  }
  if (h.all) return { args: [], label: "all history" }
  return { args: ["--depth", "1"], label: "depth 1" }
}

// ---- refs ---------------------------------------------------------------------------------------------------

/** What to fetch for a ref: a branch (cloned by name), or a refspec or full SHA (fetched into an empty repo). */
export function refWant(ref: string): { branch?: string; want: string; label: string } {
  const pr = /^(?:pr\/|#)(\d+)$/i.exec(ref)
  if (pr) return { want: `+refs/pull/${pr[1]}/head:refs/remotes/origin/pr/${pr[1]}`, label: `pr/${pr[1]}` }
  if (FULL_SHA.test(ref)) return { want: ref, label: ref }
  if (/^[0-9a-f]{7,39}$/.test(ref))
    throw new WorktreeError("a short SHA cannot be fetched by itself: pass the full one")
  const branch = ref.replace(/^origin\//, "")
  if (!/^[\w./-]+$/.test(branch) || branch.includes("..") || branch.startsWith("-") || branch.endsWith("/"))
    throw new WorktreeError(`bad ref ${ref}: <branch>, origin/<branch>, a full SHA or pr/<N>`)
  return { branch, want: `+refs/heads/${branch}:refs/remotes/origin/${branch}`, label: `origin/${branch}` }
}

function checkPaths(items: string[]): string[] {
  return items.map((raw) => {
    const p = raw.replace(/\/+$/, "")
    if (!p || p.startsWith("/") || p.startsWith("-") || p.split("/").some((s) => s === ".." || s === ".git"))
      throw new WorktreeError(`bad --path ${raw}: a folder inside the repo, relative to its root`)
    return p
  })
}

function g(args: string[], cwd: string, timeoutMs = 60_000, env?: Record<string, string>) {
  return git.run(args, cwd, { check: false, timeoutMs, env })
}

function failure(r: git.Result, what: string, url: string): WorktreeError {
  if (git.needsAuth(r.stderr)) return new WorktreeError(git.authHint(url))
  const line = r.stderr
    .split("\n")
    .map((l) => l.replace(/^(?:fatal|error): /, "").trim())
    .find(Boolean)
  return new WorktreeError(`${what}: ${line ?? `git exited ${r.code}`}`)
}

/** How far back HEAD's history goes in a clone, from what it has (never fetched to answer). */
export async function span(
  dir: string,
): Promise<{ count: number; oldest: number; date: string; shallow: boolean }> {
  const count = Number((await g(["rev-list", "--count", "HEAD"], dir, 60_000, NO_LAZY)).stdout.trim()) || 0
  const times = (await g(["log", "--format=%ct", "HEAD"], dir, 60_000, NO_LAZY)).stdout
    .split("\n")
    .filter(Boolean)
    .map(Number)
  const oldest = times.length ? Math.min(...times) : 0
  const shallow = (await g(["rev-parse", "--is-shallow-repository"], dir)).stdout.trim() === "true"
  return { count, oldest, date: oldest ? new Date(oldest * 1000).toISOString().slice(0, 10) : "", shallow }
}

/**
 * Fetch one ref into a clone without cutting the history it has: a deeper clone fetches back to its oldest
 * commit's date, a complete one fetches everything new.
 */
async function fetchKeeping(dir: string, want: string, url: string): Promise<void> {
  const s = await span(dir)
  const keep = !s.shallow ? [] : s.count <= 1 ? ["--depth", "1"] : [`--shallow-since=@${s.oldest}`]
  const base = [...SLOW, "fetch", "-q", "--filter=blob:none", "--no-tags"]
  let r = await g([...base, ...keep, "origin", want], dir, TIMEOUT)
  if (r.code !== 0 && /no commits selected/.test(r.stderr))
    r = await g([...base, "--depth", "1", "origin", want], dir, TIMEOUT)
  if (r.code !== 0) throw failure(r, `fetching ${want}`, url)
}

// ---- making one ---------------------------------------------------------------------------------------------

async function cloneInto(
  repo: Repo,
  path: string,
  ref: string | undefined,
  h: History,
  sparse: string[],
): Promise<{ sha: string; label: string; branch: string | null }> {
  const url = cloneUrl(repo)
  const hist = historyArgs(repo, h)
  const want = ref ? refWant(ref) : null
  mkdirSync(dirname(path), { recursive: true })
  let label: string
  let branch: string | null = null
  try {
    if (!want || want.branch) {
      const r = await g(
        [
          ...SLOW,
          "clone",
          "-q",
          ...hist.args,
          "--filter=blob:none",
          "--single-branch",
          "--no-tags",
          "--no-checkout",
          ...(want?.branch ? ["--branch", want.branch] : []),
          url,
          path,
        ],
        dirname(path),
        TIMEOUT,
      )
      if (r.code !== 0) {
        if (/no commits selected/.test(r.stderr))
          throw new WorktreeError(
            `nothing on ${ref ?? "the default branch"} is newer than ${hist.label}: an older --since, or --commits N`,
          )
        if (/Remote branch .* not found|couldn't find remote ref/i.test(r.stderr))
          throw new WorktreeError(`no branch ${want?.branch} on ${shown(url)}`)
        throw failure(r, `cloning ${shown(url)}`, url)
      }
      branch = (await g(["symbolic-ref", "--short", "-q", "HEAD"], path)).stdout.trim()
      label = `origin/${branch}`
    } else {
      await git.run(["init", "-q", path], dirname(path))
      await git.run(["remote", "add", "origin", url], path)
      const r = await g(
        [...SLOW, "fetch", "-q", ...hist.args, "--filter=blob:none", "--no-tags", "origin", want.want],
        path,
        TIMEOUT,
      )
      if (r.code !== 0) {
        if (/couldn't find remote ref|not our ref|unadvertised object/i.test(r.stderr))
          throw new WorktreeError(`cannot find ${ref} on ${shown(url)}`)
        throw failure(r, `fetching ${ref} of ${shown(url)}`, url)
      }
      label = want.label
    }
    if (sparse.length) {
      const r = await g(["sparse-checkout", "set", "--", ...sparse], path)
      if (r.code !== 0) throw failure(r, "sparse-checkout", url)
    }
    const target = branch ?? "FETCH_HEAD"
    const co = await g(["checkout", "-q", "--detach", target], path, TIMEOUT)
    if (co.code !== 0) throw failure(co, "checkout", url)
    if (branch) {
      await g(["branch", "-q", "-D", branch], path)
      await g(["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`], path)
    }
  } catch (error) {
    rmSync(path, { recursive: true, force: true })
    throw error
  }
  const sha = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  return { sha, label, branch }
}

/** Notes for --path folders the checked-out commit does not have (trees only: no blob is fetched). */
async function missingPaths(path: string, sparse: string[]): Promise<string[]> {
  const out: string[] = []
  for (const p of sparse)
    if (!(await g(["ls-tree", "--name-only", "HEAD", "--", p], path, 60_000, NO_LAZY)).stdout.trim())
      out.push(`--path ${p} is not in this commit: nothing is checked out for it`)
  return out
}

function urlRepoOf(cfg: Ops, name: string): Repo {
  const repo = cfg.repos.find((r) => r.name === name)
  if (!repo) throw new WorktreeError(`no repo named ${name} in repos.yaml`)
  if (repo.kind !== "url")
    throw new WorktreeError(`${name} is a path: repo (worked on in place); worktrees are for url: repos`)
  return repo
}

export interface CloneOptions {
  ref?: string
  pr?: number
  branch?: string
  record?: string
  paths?: string[]
  history?: History
  notes?: string[]
}

/** Make wt/<repo>/<slug> as a fast clone. */
export async function create(root: string, cfg: Ops, id: string, opts: CloneOptions = {}): Promise<Worktree> {
  const [name, slug] = parseId(id)
  const repo = urlRepoOf(cfg, name)
  if (opts.branch)
    throw new WorktreeError(
      "a sandbox makes no branches: read code from a clone (--ref, --pr), and hand changes off to a local session",
    )
  if (!SLUG.test(slug))
    throw new WorktreeError("a worktree slug is lowercase letters, digits, dots, dashes and underscores")
  if (opts.ref !== undefined && opts.pr !== undefined) throw new WorktreeError("give one of --ref or --pr")
  const path = wtPath(root, name, slug)
  if (existsSync(path)) throw new WorktreeError(`${paths.short(path)} exists already`)
  const max = cfg.num("worktrees.max", 0) || DEFAULT_MAX
  const pinned = (await list(root, cfg)).filter((w) => !w.standing)
  if (pinned.length >= max)
    throw new WorktreeError(`${pinned.length} clones already (cap ${max}): wh wt rm <repo>/<slug> first`)
  const sparse = checkPaths(opts.paths ?? [])
  historyArgs(repo, opts.history)
  const ref = opts.pr !== undefined ? `pr/${opts.pr}` : opts.ref
  const started = Date.now()
  const c = await cloneInto(repo, path, ref, opts.history ?? {}, sparse)
  const notes = opts.notes ?? []
  notes.push(
    `cloned ${name} @ ${c.sha.slice(0, 9)} (${c.label}, ${historyArgs(repo, opts.history).label}, blobless${sparse.length ? `, sparse: ${sparse.join(" ")}` : ""}) in ${Math.round((Date.now() - started) / 1000)}s`,
    ...(await missingPaths(path, sparse)),
  )
  const state = readState(root)
  state[id] = { created: new Date().toISOString(), ref: c.label, clone: true }
  writeState(root, state)
  if (opts.record) attach(root, id, opts.record)
  const made = (await list(root, cfg)).find((w) => w.id === id)
  if (!made) throw new WorktreeError(`${id} was not created`)
  return made
}

async function remoteDefault(repo: Repo): Promise<string> {
  if (repo.defaultBranch) return repo.defaultBranch
  const url = cloneUrl(repo)
  const r = await git.remote(["ls-remote", "--symref", url, "HEAD"], paths.stateDir(), url, {
    check: false,
    timeoutMs: 60_000,
  })
  const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(r.stdout)
  if (r.code !== 0 || !m) throw failure(r, `asking ${shown(url)} for its default branch`, url)
  return m[1] as string
}

/** The standing clone of a repo: made, or moved to the latest default branch while clean. */
export async function standing(
  root: string,
  cfg: Ops,
  repo: Repo,
  opts: { fetch?: boolean; paths?: string[]; history?: History } = {},
): Promise<string> {
  const sparse = checkPaths(opts.paths ?? [])
  const known = Object.entries(readState(root)).find(([k, e]) => e.standing && k.startsWith(`${repo.name}/`))
  const branch = known ? null : await remoteDefault(repo)
  const id =
    known?.[0] ?? `${repo.name}/${(branch as string).toLowerCase().replaceAll(/[^a-z0-9._-]+/g, "-")}`
  const path = wtPath(root, repo.name, parseId(id)[1])
  if (!existsSync(path)) {
    mkdirSync(paths.stateDir(), { recursive: true })
    const c = await cloneInto(repo, path, undefined, opts.history ?? {}, sparse)
    const state = readState(root)
    state[id] = { created: new Date().toISOString(), ref: c.label, standing: true, clone: true }
    writeState(root, state)
    return `${id}: cloned at ${c.label} (${c.sha.slice(0, 9)}, ${historyArgs(repo, opts.history).label})`
  }
  const notes: string[] = []
  if (sparse.length) {
    if ((await g(["config", "--bool", "core.sparseCheckout"], path)).stdout.trim() === "true") {
      await git.run(["sparse-checkout", "add", "--", ...sparse], path)
      notes.push(`now also has ${sparse.join(" ")}`, ...(await missingPaths(path, sparse)))
    } else notes.push("a full checkout already; --path adds nothing")
  }
  let line = `${id}: up to date`
  if (opts.fetch !== false) line = await moveStanding(root, id, path)
  if (opts.history && (opts.history.since || opts.history.commits || opts.history.all))
    notes.push(await deepenAt(repo, id, path, opts.history))
  return [line, ...notes.map((n) => `  ${n}`)].join("\n")
}

async function moveStanding(root: string, id: string, path: string): Promise<string> {
  const ref = readState(root)[id]?.ref ?? ""
  const head = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  const url = await git.remoteUrl(path)
  try {
    await fetchKeeping(path, "HEAD", url)
  } catch (error) {
    return `${id}: fetch failed (${(error as Error).message}); staying at ${head.slice(0, 9)}`
  }
  const tip = (await git.run(["rev-parse", "FETCH_HEAD"], path)).stdout.trim()
  if (ref.startsWith("origin/")) await g(["update-ref", `refs/remotes/${ref}`, tip], path)
  if (tip === head) return `${id}: up to date`
  if ((await git.status(path)).length) return `${id}: has local changes, left at ${head.slice(0, 9)}`
  await git.run(["checkout", "-q", "--detach", tip], path, { timeoutMs: TIMEOUT })
  return `${id}: moved to ${ref || "the default branch"} (${tip.slice(0, 9)})`
}

/** Move a clone to another ref in place. */
export async function switchTo(root: string, cfg: Ops, id: string, ref: string): Promise<string> {
  const [name] = parseId(id)
  urlRepoOf(cfg, name)
  const entry = readState(root)[id]
  const path = wtPath(root, ...parseId(id))
  if (!existsSync(path)) throw new WorktreeError(`no clone ${id}: wh wt new ${id} --ref ${ref}`)
  if (entry?.standing)
    throw new WorktreeError(
      `${id} follows the default branch: make another clone (wh wt new ${name}/<slug> --ref ${ref})`,
    )
  if (!existsSync(join(path, ".git")) || !statSync(join(path, ".git")).isDirectory())
    throw new WorktreeError(`${id} is not a fast clone`)
  if ((await git.status(path)).length)
    throw new WorktreeError(`${id} has uncommitted changes; switching would carry them to ${ref}`)
  const want = refWant(ref)
  const head = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  await fetchKeeping(path, want.want, await git.remoteUrl(path))
  await git.run(["checkout", "-q", "--detach", "FETCH_HEAD"], path, { timeoutMs: TIMEOUT })
  const sha = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  const state = readState(root)
  state[id] = { ...(state[id] ?? { created: new Date().toISOString(), clone: true }), ref: want.label }
  writeState(root, state)
  return `${id}: from ${head.slice(0, 9)} (${entry?.ref ?? "?"}) to ${sha.slice(0, 9)} (${want.label})`
}

async function deepenAt(repo: Repo, id: string, path: string, h: History): Promise<string> {
  const hist = historyArgs(repo, h)
  const before = await span(path)
  const was = `${before.count} commit${before.count === 1 ? "" : "s"}, back to ${before.date}`
  if (!before.shallow) return `${id} already has all of its history (${was})`
  let args: string[]
  if (h.commits !== undefined) {
    if (before.count >= h.commits) return `${id} already has ${was}`
    args = ["--depth", String(h.commits)]
  } else if (hist.epoch !== undefined) {
    if (before.oldest <= hist.epoch) return `${id} already has ${was}`
    args = [`--shallow-since=@${hist.epoch}`]
  } else args = ["--unshallow"]
  const head = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  const url = await git.remoteUrl(path)
  const r = await g(
    [...SLOW, "fetch", "-q", "--filter=blob:none", "--no-tags", ...args, "origin", head],
    path,
    TIMEOUT,
  )
  if (r.code !== 0) throw failure(r, `deepening ${id} (it still has ${was})`, url)
  const now = await span(path)
  return `${id} now has ${now.count} commits, back to ${now.date} (was ${was})`
}

/** More of a clone's history. Never shortens it. */
export async function deepen(root: string, cfg: Ops, id: string, h: History): Promise<string> {
  const [name, slug] = parseId(id)
  const repo = urlRepoOf(cfg, name)
  if (!h.since && h.commits === undefined && !h.all)
    throw new WorktreeError("deepen needs --since <Nd|Nw|Nm|Ny|YYYY-MM-DD>, --commits N or --all-history")
  const path = wtPath(root, name, slug)
  if (!existsSync(join(path, ".git"))) throw new WorktreeError(`no clone ${id}`)
  return await deepenAt(repo, id, path, h)
}

// ---- listing and removing -----------------------------------------------------------------------------------

/** Every clone under wt/. */
export async function list(root: string, cfg: Ops): Promise<Worktree[]> {
  const state = readState(root)
  const out: Worktree[] = []
  for (const repo of cfg.repos.filter((r) => r.kind === "url")) {
    const base = join(wtRoot(root), repo.name)
    if (!existsSync(base)) continue
    for (const slug of readdirSync(base).toSorted()) {
      const path = join(base, slug)
      const dotgit = join(path, ".git")
      if (!existsSync(dotgit) || !statSync(dotgit).isDirectory()) continue
      const id = `${repo.name}/${slug}`
      const head = (await g(["rev-parse", "HEAD"], path)).stdout.trim() || null
      out.push({
        id,
        repo: repo.name,
        slug,
        path,
        head,
        branch: null,
        standing: Boolean(state[id]?.standing),
        createdBranch: false,
        unpushed: 0,
        changes: (await git.status(path).catch(() => [])).length,
        records: [],
        install: null,
        codegen: null,
      })
    }
  }
  return out
}

export function remove(root: string, id: string): void {
  const path = wtPath(root, ...parseId(id))
  if (!existsSync(join(path, ".git"))) throw new WorktreeError(`no clone ${id}`)
  rmSync(path, { recursive: true, force: true })
  writeState(root, Object.fromEntries(Object.entries(readState(root)).filter(([k]) => k !== id)))
}

// ---- reading history ----------------------------------------------------------------------------------------

async function have(dir: string, rev: string): Promise<string | null> {
  const r = await g(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], dir, 30_000, NO_LAZY)
  return r.code === 0 ? r.stdout.trim() : null
}

/** A ref as this clone has it, never fetched: a SHA it holds, origin/<branch>, pr/<N>, a tag, or its default. */
async function resolveHere(
  dir: string,
  ref: string | undefined,
  label: string | undefined,
): Promise<string | null> {
  if (!ref)
    return (
      (await have(dir, "refs/remotes/origin/HEAD")) ??
      (label?.startsWith("origin/") ? have(dir, "HEAD") : null)
    )
  if (/^[0-9a-f]{7,40}$/.test(ref)) {
    const sha = await have(dir, ref)
    return sha && sha.startsWith(ref) ? sha : null
  }
  const pr = /^(?:pr\/|#)(\d+)$/i.exec(ref)
  if (pr)
    return (
      (await have(dir, `refs/remotes/origin/pr/${pr[1]}`)) ??
      (label === `pr/${pr[1]}` ? have(dir, "HEAD") : null)
    )
  const b = ref.replace(/^origin\//, "")
  return (
    (await have(dir, `refs/remotes/origin/${b}`)) ??
    (await have(dir, `refs/tags/${b}`)) ??
    (label === `origin/${b}` ? have(dir, "HEAD") : null)
  )
}

/**
 * A clone of `name` that holds every ref (and, for a range, the history between the first two), the standing one
 * first. Otherwise an error naming what to run.
 */
export async function holding(
  root: string,
  cfg: Ops,
  name: string,
  refs: (string | undefined)[],
  range = false,
): Promise<{ repo: Repo; dir: string; revs: string[] }> {
  const repo = urlRepoOf(cfg, name)
  const state = readState(root)
  const clones = (await list(root, cfg))
    .filter((w) => w.repo === name)
    .toSorted((a, b) => Number(b.standing) - Number(a.standing))
  // The clone holding the newer end (the last ref): deepening it is the way to the range.
  let some: string | null = null
  for (const w of clones) {
    const found: (string | null)[] = []
    for (const r of refs) found.push(await resolveHere(w.path, r, state[w.id]?.ref))
    if (found.at(-1) && !some) some = w.id
    if (found.some((x) => !x)) continue
    const revs = found as string[]
    if (range && revs.length === 2) {
      const mb = await g(["merge-base", revs[0] as string, revs[1] as string], w.path, 30_000, NO_LAZY)
      if (mb.code !== 0) continue
    }
    return { repo, dir: w.path, revs }
  }
  const named = refs.map((r) => r ?? "the default branch").join(" and ")
  const how = !clones.length
    ? `wh repos sync ${name} (the standing clone), or wh wt new ${name}/<slug> --ref <ref>`
    : some
      ? `wh wt deepen ${some} --since <date before the older end>, or wh wt switch ${some} --ref <ref>`
      : `wh wt new ${name}/<slug> --ref <ref> --since <date>, or wh wt switch ${clones.find((c) => !c.standing)?.id ?? `${name}/<slug>`} --ref <ref>`
  throw new WorktreeError(
    `no clone of ${name} holds ${range ? `the history between ${named}` : named} (clones here are shallow): ${how}, then run this again.${ghHint(repo)}`,
  )
}
