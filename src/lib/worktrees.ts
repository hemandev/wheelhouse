// url: repos (decision 0012): one bare mirror per repo in the per-user state folder, shared by every ops repo
// on the machine, and worktrees in the ops repo at wt/<repo>/<slug>.
//
//   standing   wt/<repo>/<default branch>, detached at origin/<default>, moved forward by `wh sync` while clean
//   new        at a ref, a pull request (--pr N), or on a branch (new, or an existing remote one); the checkout may
//              take minutes (a monorepo), and a failed or timed-out one is cleaned up so a retry works; install
//              runs through `mise exec` when the worktree pins its tools
//   push       only branches made here (`wh wt new --branch` of a new name): rebase (keeping merges) only when the
//              remote branch moved, retry, never force
//   rm         saves a patch, untracked and ignored files (no dependency folders) and unpushed commits to
//              .cache/trash/ for 30 days first; refuses unpushed commits without --force; `restore` brings it back
//   history    log, diff, show, owners (CODEOWNERS), search (git grep), straight from the mirror
//   cleanup    `wh sync` (worktrees.cleanup: auto) and `wh wt gc` move to the trash the worktrees that are done:
//              every record using it closed, its branch merged, or untouched for worktrees.stale_days; never a
//              standing one, one with uncommitted changes, or one with unpushed commits
//   adopt      `wh repos adopt` moves an existing bare mirror (and its worktrees) into place without re-cloning
//   sandbox    no mirrors: each worktree is a fast clone of its own (clones.ts), and branches, pushes, installs and
//              mirror commands are refused
//
// A repo with `clone: on-request` is never cloned in the background, by doctor or by a history read: only by
// `wh repos sync <name>` (the guard asks first). A clone that died halfway is finished by the next one.
// `local_files` (an .env, local data) live once per person in the state folder and are linked into each new
// worktree; paths in `exclude` (and tool files such as mise.lock) never count as changes.
//
// Machine state (what was made here, install runs) is in .cache/wt/; which records use a worktree is in each
// record's front matter (`worktrees:`), so teammates see it too.

import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import type { Ops, Repo } from "./config.ts"
import * as git from "./git.ts"
import * as githooks from "./githooks.ts"
import { matchAny } from "./globs.ts"
import * as paths from "./paths.ts"
import * as records from "./records.ts"
import * as clones from "./clones.ts"
import * as sandbox from "./sandbox.ts"
import { withLock } from "./sharing.ts"
import { WorktreeError, attach, parseId, readState, writeState, wtPath, wtRoot } from "./wtbase.ts"
import type { Entry, InstallState, Step, Worktree } from "./wtbase.ts"

export { WorktreeError, attach, parseId, readState, writeState, wtPath, wtRoot } from "./wtbase.ts"
export type { Entry, InstallState, Step, Worktree } from "./wtbase.ts"

const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/
const TRASH_DAYS = 30
/** Folders never copied to the trash: they come back with an install. */
const HEAVY = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".gradle",
  ".terraform",
  ".cache",
])

// ---- where things are ---------------------------------------------------------------------------------------

/** A filesystem-safe key for a git URL: host/path without scheme, user or `.git`. */
export function mirrorKey(url: string): string {
  const s = url
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
  return (
    s
      .split(/[/\\:]+/)
      .map((p) => p.replaceAll(/[^\w.-]/g, "_"))
      .filter((p) => p && p !== "." && p !== "..")
      .join("/") || "repo"
  )
}

export function mirrorDir(repo: Repo): string {
  return join(paths.stateDir(), "mirrors", `${mirrorKey(repo.url ?? repo.name)}.git`)
}

function urlRepo(cfg: Ops, name: string): Repo {
  const repo = cfg.repos.find((r) => r.name === name)
  if (!repo) throw new WorktreeError(`no repo named ${name} in repos.yaml`)
  if (repo.kind !== "url")
    throw new WorktreeError(`${name} is a path: repo (worked on in place); worktrees are for url: repos`)
  return repo
}

// ---- machine state ------------------------------------------------------------------------------------------

/** Branches made here (`<repo>:<branch>`): the only ones `wh wt push` pushes. They outlive their worktrees. */
const branchesFile = (root: string) => join(paths.cacheDir(root), "wt", "branches.json")

function madeHere(root: string): Set<string> {
  try {
    return new Set(JSON.parse(readFileSync(branchesFile(root), "utf-8")) as string[])
  } catch {
    return new Set()
  }
}

function markMadeHere(root: string, repo: string, branch: string) {
  const set = madeHere(root)
  set.add(`${repo}:${branch}`)
  mkdirSync(dirname(branchesFile(root)), { recursive: true })
  writeFileSync(branchesFile(root), `${JSON.stringify([...set].toSorted(), null, 1)}\n`)
}

// ---- mirrors ------------------------------------------------------------------------------------------------

const REMOTE_HEADS = "+refs/heads/*:refs/remotes/origin/*"
/** Files tools write in a checkout that are never a change of yours. */
export const DEFAULT_EXCLUDES = ["mise.lock", ".mise/locks/", ".DS_Store"]

/**
 * Untracked files mise writes on its own (lockfiles, its .mise/ folder). They are not work: a worktree whose only
 * changes are these counts as clean, so cleanup does not keep it forever. Worktrees made before the excludes above
 * existed, or by a mise that writes elsewhere, still show them in git status.
 */
export function toolNoise(e: git.StatusEntry): boolean {
  if (e.xy !== "??") return false
  const p = e.path.replaceAll("\\", "/")
  const name = p.replace(/\/$/, "").split("/").at(-1) ?? ""
  return name === "mise.lock" || name === ".mise.lock" || p === ".mise/" || p.startsWith(".mise/")
}

/** Uncommitted changes that are someone's work: git status without mise's own files. */
export async function ownChanges(path: string): Promise<git.StatusEntry[]> {
  return (await git.status(path)).filter((e) => !toolNoise(e))
}

export function mirrored(repo: Repo): boolean {
  return existsSync(join(mirrorDir(repo), "HEAD"))
}

/** A mirror whose clone finished but whose first fetch did not (it has no origin branches yet). */
async function half(dir: string): Promise<boolean> {
  const r = await git.run(["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin"], dir, {
    check: false,
  })
  return r.code === 0 && !r.stdout.trim()
}

/** The block wheelhouse keeps in the mirror's info/exclude (shared by every worktree of it). */
function writeExcludes(dir: string, repo: Repo) {
  const f = join(dir, "info", "exclude")
  mkdirSync(dirname(f), { recursive: true })
  const text = existsSync(f) ? readFileSync(f, "utf-8") : ""
  const begin = "# wheelhouse:begin"
  const end = "# wheelhouse:end"
  const kept = text.replace(new RegExp(`${begin}[\\s\\S]*?${end}\\n?`), "")
  const lines = [
    ...DEFAULT_EXCLUDES,
    ...repo.exclude,
    ...repo.localFiles.map((l) => `/${l.replace(/^\/+/, "")}`),
  ]
  const block = `${begin} (exclude, local_files in repos.yaml; rewritten by wheelhouse)\n${lines.join("\n")}\n${end}\n`
  if (`${kept}${block}` !== text) writeFileSync(f, `${kept.replace(/\n*$/, kept ? "\n" : "")}${block}`)
}

/** Refuses to clone a repo that is only cloned on request, unless this call is that request. */
function mayClone(repo: Repo, requested: boolean) {
  if (repo.clone === "on-request" && !requested && !mirrored(repo))
    throw new WorktreeError(
      `${repo.name} is cloned only on request${repo.sizeHint ? ` (${repo.sizeHint})` : ""}: ask the user, then \`wh repos sync ${repo.name}\``,
    )
}

function identityOf(spec: string | null): { name: string; email: string } | null {
  const m = spec ? /^\s*(.+?)\s*<([^>]+)>\s*$/.exec(spec) : null
  return m ? { name: m[1] as string, email: m[2] as string } : null
}

/**
 * The mirror of a url repo, cloned when missing (a `clone: on-request` repo only when `requested`) and fetched
 * unless `fetch` is false. A mirror whose first fetch never finished is finished now.
 */
export async function ensureMirror(
  repo: Repo,
  opts: {
    fetch?: boolean
    requested?: boolean
    /** Skip the fetch when the last one is younger than this. */
    maxAgeMs?: number
    /** A failed fetch of an existing mirror is a note here, not an error (work goes on from the last fetch). */
    notes?: string[]
  } = {},
): Promise<string> {
  if (sandbox.on())
    throw new WorktreeError(
      `no mirrors in a sandbox: read ${repo.name} from a fast clone (wh repos sync ${repo.name}, or wh wt new ${repo.name}/<slug> [--ref R] [--path DIR])`,
    )
  const dir = mirrorDir(repo)
  mayClone(repo, Boolean(opts.requested))
  mkdirSync(dirname(dir), { recursive: true })
  // One clone or fetch of a mirror at a time: the background sync and a new worktree may meet.
  const done = await withLock(`${dir}.lock`, () => mirrorNow(repo, dir, opts), 3_600_000, 1_800_000)
  return done
}

/** When the mirror was last fetched (ms since epoch), 0 when never. */
export function lastFetch(repo: Repo): number {
  return Math.max(records.mtime(join(mirrorDir(repo), "FETCH_HEAD")), 0)
}

async function mirrorNow(
  repo: Repo,
  dir: string,
  opts: { fetch?: boolean; maxAgeMs?: number; notes?: string[] },
): Promise<string> {
  const fresh = !existsSync(join(dir, "HEAD"))
  if (fresh || (await half(dir))) {
    mkdirSync(dirname(dir), { recursive: true })
    if (fresh) {
      // A folder left by a clone that died before writing HEAD would make git refuse.
      rmSync(dir, { recursive: true, force: true })
      await git.remote(
        ["clone", "--bare", "--quiet", repo.url as string, dir],
        dirname(dir),
        repo.url as string,
        {
          timeoutMs: 1_800_000,
        },
      )
    }
    await git.run(["config", "remote.origin.fetch", REMOTE_HEADS], dir)
    await git.remote(["fetch", "--quiet", "--prune", "origin"], dir, repo.url as string, {
      timeoutMs: 1_800_000,
    })
    // A bare clone copies the remote's branches as local ones; drop them so worktrees can make branches freely.
    const heads = (await git.run(["for-each-ref", "--format=%(refname)", "refs/heads"], dir)).stdout
      .split("\n")
      .filter(Boolean)
    if (heads.length)
      await git.run(["update-ref", "--stdin"], dir, { input: heads.map((h) => `delete ${h}\n`).join("") })
    await git.run(["remote", "set-head", "origin", "--auto"], dir, { check: false, timeoutMs: 60_000 })
  } else if (opts.fetch !== false && !(opts.maxAgeMs && Date.now() - lastFetch(repo) < opts.maxAgeMs)) {
    const r = await git.remote(["fetch", "--quiet", "--prune", "origin"], dir, repo.url as string, {
      timeoutMs: 600_000,
      check: !opts.notes,
    })
    if (r.code !== 0 && opts.notes) {
      const why = git.needsAuth(r.stderr)
        ? git.authHint(repo.url as string)
        : (r.stderr.trim().split("\n").at(-1) ?? "")
      const age = lastFetch(repo)
      opts.notes.push(
        `${repo.name}: could not fetch (${why.slice(0, 200)}); working from the last fetch${age ? `, ${Math.round((Date.now() - age) / 60_000)} minutes old` : ""}`,
      )
    }
  }
  const id = identityOf(repo.identity)
  if (id) {
    await git.run(["config", "user.name", id.name], dir)
    await git.run(["config", "user.email", id.email], dir)
  }
  writeExcludes(dir, repo)
  return dir
}

// ---- local files ----------------------------------------------------------------------------------------------

/** Where a repo's `local_files` live for this person: one copy, shared by every worktree of the repo. */
export function localFilesDir(repo: Repo): string {
  return join(paths.stateDir(), "local-files", mirrorKey(repo.url ?? repo.name))
}

/** Link (on Windows, copy) each local file that exists in the store into a worktree, where nothing is yet. */
export function linkLocalFiles(repo: Repo, path: string): string[] {
  const store = localFilesDir(repo)
  const linked: string[] = []
  for (const rel of repo.localFiles) {
    const src = join(store, rel)
    const dst = join(path, rel)
    if (!existsSync(src)) continue
    try {
      lstatSync(dst)
      continue
    } catch {
      // nothing there: link it
    }
    mkdirSync(dirname(dst), { recursive: true })
    if (process.platform === "win32") cpSync(src, dst, { recursive: true })
    else symlinkSync(src, dst)
    linked.push(rel)
  }
  return linked
}

/** Each local file and whether this person has it; `from` copies them in from a folder (an old checkout). */
export function localFiles(
  repo: Repo,
  from?: string,
): { path: string; present: boolean; imported: boolean }[] {
  const store = localFilesDir(repo)
  return repo.localFiles.map((rel) => {
    let imported = false
    const src = from ? join(from, rel) : ""
    if (src && existsSync(src) && !existsSync(join(store, rel))) {
      mkdirSync(dirname(join(store, rel)), { recursive: true })
      if (statSync(src).isDirectory()) cpSync(src, join(store, rel), { recursive: true })
      else copyFileSync(src, join(store, rel))
      imported = true
    }
    return { path: rel, present: existsSync(join(store, rel)), imported }
  })
}

export async function defaultBranch(repo: Repo, mirror: string): Promise<string> {
  if (repo.defaultBranch) return repo.defaultBranch
  const head = await git.run(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], mirror, {
    check: false,
  })
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, "")
  for (const b of ["main", "master", "trunk"])
    if (
      (
        await git.run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${b}`], mirror, {
          check: false,
        })
      ).code === 0
    )
      return b
  throw new WorktreeError(`cannot tell ${repo.name}'s default branch: set default_branch in repos.yaml`)
}

async function resolveRef(mirror: string, ref: string): Promise<string> {
  for (const candidate of [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`, ref]) {
    const r = await git.run(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], mirror, {
      check: false,
    })
    if (r.code === 0) return r.stdout.trim()
  }
  throw new WorktreeError(`${ref} is not a branch, tag or commit of the mirror (fetched just now)`)
}

/** Where pull request heads are, by code host; `pr_ref` in repos.yaml overrides. */
export function prRefPattern(repo: Repo): string {
  if (repo.prRef) return repo.prRef
  const url = repo.url ?? ""
  if (/gitlab/i.test(url)) return "refs/merge-requests/{n}/head"
  if (/dev\.azure\.com|visualstudio\.com/i.test(url)) return "refs/pull/{n}/merge"
  if (/bitbucket/i.test(url))
    throw new WorktreeError("Bitbucket does not publish pull request refs: use --branch with the PR's branch")
  return "refs/pull/{n}/head"
}

// ---- worktrees ----------------------------------------------------------------------------------------------

async function mirrorWorktrees(
  mirror: string,
): Promise<{ path: string; head: string | null; branch: string | null }[]> {
  const r = await git.run(["worktree", "list", "--porcelain"], mirror, { check: false })
  if (r.code !== 0) return []
  const out: { path: string; head: string | null; branch: string | null }[] = []
  let cur: { path: string; head: string | null; branch: string | null } | null = null
  for (const line of `${r.stdout}\n`.split("\n")) {
    if (line.startsWith("worktree ")) cur = { path: line.slice(9), head: null, branch: null }
    else if (cur && line.startsWith("HEAD ")) cur.head = line.slice(5)
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "")
    else if (line === "" && cur) {
      out.push(cur)
      cur = null
    }
  }
  return out
}

/** Records that list a worktree in their front matter. */
function attachedRecords(root: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const r of records.allRecords(root)) {
    const ids = r.meta.worktrees
    for (const id of Array.isArray(ids) ? ids.map(String) : [])
      out.set(id, [...(out.get(id) ?? []), r.rel(root)])
  }
  return out
}

/**
 * Commits on HEAD that no remote branch has, unless their work reached the default branch anyway: each one
 * cherry-picked or rebased there (git cherry), or the branch squash-merged (the default branch holds every
 * file the branch changed exactly as HEAD has it). A squash merge deletes the remote branch, so the plain
 * count alone calls merged work unpushed.
 */
export async function unpushedCount(path: string, defaultRef?: string | null): Promise<number> {
  const r = await git.run(["rev-list", "--count", "HEAD", "--not", "--remotes"], path, { check: false })
  const n = Number(r.stdout.trim()) || 0
  if (!n || !defaultRef) return n
  const cherry = await git.run(["cherry", defaultRef, "HEAD"], path, { check: false })
  if (cherry.code === 0 && !cherry.stdout.split("\n").some((l) => l.startsWith("+"))) return 0
  const base = (await git.run(["merge-base", defaultRef, "HEAD"], path, { check: false })).stdout.trim()
  if (!base) return n
  const files = (await git.run(["diff", "--name-only", "-z", base, "HEAD"], path, { check: false })).stdout
    .split("\0")
    .filter(Boolean)
  if (!files.length) return 0
  const same = await git.run(["diff", "--quiet", defaultRef, "HEAD", "--", ...files], path, { check: false })
  return same.code === 0 ? 0 : n
}

/** Run `fn` over `items`, at most `limit` at a time, keeping their order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/** How many worktrees are checked at once (each check runs a few git commands). */
const LIST_CONCURRENCY = 8

/**
 * Every worktree under wt/ of every url repo whose mirror exists. `light` leaves out the per-worktree git checks
 * (uncommitted changes and unpushed commits, reported as 0): for callers that only need the worktrees themselves.
 */
export async function list(root: string, cfg: Ops, opts: { light?: boolean } = {}): Promise<Worktree[]> {
  if (sandbox.on()) {
    const attached = attachedRecords(root)
    return (await clones.list(root, cfg)).map((w) => ({ ...w, records: attached.get(w.id) ?? [] }))
  }
  const state = readState(root)
  const made = madeHere(root)
  const attached = attachedRecords(root)
  const perRepo = await Promise.all(
    cfg.repos
      .filter((r) => r.kind === "url")
      .map(async (repo) => {
        const mirror = mirrorDir(repo)
        if (!existsSync(join(mirror, "HEAD"))) return []
        const base = join(wtRoot(root), repo.name)
        const [def, found] = await Promise.all([
          opts.light
            ? null
            : defaultBranch(repo, mirror)
                .then((b) => `refs/remotes/origin/${b}`)
                .catch(() => null),
          mirrorWorktrees(mirror),
        ])
        return found
          .filter((w) => paths.isWithin(w.path, base) && paths.canonical(w.path) !== paths.canonical(base))
          .map((w) => ({ repo, base, def, w }))
      }),
  )
  // A worktree inside another one (an ops repo's worktree holds its own records/ mount, a second worktree of the
  // same mirror) belongs to that checkout: it is not listed, so nothing acts on it by the outer one's id.
  const all = perRepo.flat()
  const top = all.filter(({ w }) => !all.some((o) => o.w !== w && nestedIn(w.path, o.w.path)))
  const out = await mapLimit(top, LIST_CONCURRENCY, async ({ repo, base, def, w }) => {
    const slug = paths.relPosix(w.path, base).split("/")[0] as string
    const id = `${repo.name}/${slug}`
    // The path in this ops repo's own form: git reports forward slashes and long names on Windows.
    const path = wtPath(root, repo.name, slug)
    const check = existsSync(path) && !opts.light
    const [status, unpushed] = await Promise.all([
      check ? ownChanges(path).catch(() => []) : [],
      check ? unpushedCount(path, def) : 0,
    ])
    const holds = all.filter((o) => o.w !== w && nestedIn(o.w.path, w.path)).map((o) => o.w.path)
    return {
      id,
      repo: repo.name,
      slug,
      path,
      head: w.head,
      branch: w.branch,
      standing: Boolean(state[id]?.standing),
      createdBranch: Boolean(w.branch && made.has(`${repo.name}:${w.branch}`)),
      unpushed,
      changes: status.length,
      records: attached.get(id) ?? [],
      install: stepState(root, id, "install"),
      codegen: stepState(root, id, "codegen"),
      ...(holds.length ? { holds } : {}),
    } satisfies Worktree
  })
  return out.toSorted((a, b) => (a.id < b.id ? -1 : 1))
}

/** True when `child` is strictly inside `parent`. */
function nestedIn(child: string, parent: string): boolean {
  return paths.isWithin(child, parent) && !paths.samePath(child, parent)
}

export interface NewOptions {
  /** A sandbox's fast clones only: a sparse checkout of these folders. */
  paths?: string[]
  /** A sandbox's fast clones only: how much history. */
  history?: clones.History
  ref?: string
  pr?: number
  branch?: string
  from?: string
  record?: string
  install?: boolean
  standing?: boolean
  requested?: boolean
  /** Filled with what the caller should know (a failed fetch, files linked). */
  notes?: string[]
}

/** How long `git worktree add` may take: checking out a big monorepo takes minutes, like a fetch. */
export const ADD_TIMEOUT_MS = 600_000

/**
 * `git worktree add <args>` making `path`. When it fails or times out, the half-checked-out folder is removed, git
 * forgets it (worktree prune) and a branch the add made (`made`) is deleted, so running the command again works.
 */
export async function addWorktree(
  mirror: string,
  path: string,
  args: string[],
  opts: { made?: string; timeoutMs?: number } = {},
): Promise<void> {
  let why: string
  try {
    const r = await git.run(["worktree", "add", "--quiet", ...args], mirror, {
      check: false,
      timeoutMs: opts.timeoutMs ?? ADD_TIMEOUT_MS,
    })
    if (r.code === 0) return
    why = `git worktree add failed: ${r.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`
  } catch (error) {
    why = (error as Error).message
  }
  rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  await git.run(["worktree", "prune"], mirror, { check: false })
  if (opts.made) await git.run(["update-ref", "-d", `refs/heads/${opts.made}`], mirror, { check: false })
  throw new WorktreeError(
    `${why}; the half-made ${paths.short(path)} was removed, so running the command again starts afresh`,
  )
}

const FULL_SHA = /^[0-9a-f]{40}$/i
const FAST_ONLY =
  "--path, --since, --commits and --all-history are for a sandbox's fast clones; here the mirror has the whole repo and history"

/** Make wt/<repo>/<slug>. Returns the worktree. */
export async function create(root: string, cfg: Ops, id: string, opts: NewOptions = {}): Promise<Worktree> {
  if (sandbox.on()) return clones.create(root, cfg, id, opts)
  if (opts.paths?.length || opts.history) throw new WorktreeError(FAST_ONLY)
  const [name, slug] = parseId(id)
  const repo = urlRepo(cfg, name)
  if (!SLUG.test(slug))
    throw new WorktreeError("a worktree slug is lowercase letters, digits, dots, dashes and underscores")
  if ([opts.ref, opts.pr, opts.branch].filter((x) => x !== undefined).length > 1)
    throw new WorktreeError("give one of --ref, --pr or --branch")
  const path = wtPath(root, name, slug)
  if (existsSync(path)) throw new WorktreeError(`${paths.short(path)} exists already`)
  const max = cfg.num("worktrees.max", 0)
  if (max > 0 && !opts.standing) {
    const pinned = (await list(root, cfg)).filter((w) => !w.standing)
    if (pinned.length >= max)
      throw new WorktreeError(
        `${pinned.length} worktrees already (worktrees.max ${max}): wh wt gc removes the finished ones, or wh wt rm <repo>/<slug>`,
      )
  }
  const notes = opts.notes ?? []
  // A full commit the mirror already has needs no fetch; otherwise one at most every ten minutes, and a failed
  // fetch (offline) works from the last one with a note.
  const known =
    opts.ref !== undefined &&
    FULL_SHA.test(opts.ref) &&
    mirrored(repo) &&
    (await git.run(["cat-file", "-e", `${opts.ref}^{commit}`], mirrorDir(repo), { check: false })).code === 0
  const mirror = await ensureMirror(repo, {
    fetch: !known,
    maxAgeMs: 600_000,
    requested: opts.requested,
    notes: mirrored(repo) ? notes : undefined,
  })
  await git.run(["worktree", "prune"], mirror, { check: false })
  mkdirSync(dirname(path), { recursive: true })
  const entry: Entry = { created: new Date().toISOString() }
  if (opts.pr !== undefined) {
    const ref = prRefPattern(repo).replaceAll("{n}", String(opts.pr))
    const local = `refs/remotes/origin/pr/${opts.pr}`
    const f = await git.remote(
      ["fetch", "--quiet", "origin", `+${ref}:${local}`],
      mirror,
      repo.url as string,
      {
        check: false,
        timeoutMs: 600_000,
      },
    )
    if (f.code !== 0)
      throw new WorktreeError(
        `cannot fetch pull request ${opts.pr} (${ref}): ${f.stderr.trim().split("\n")[0]}`,
      )
    await addWorktree(mirror, path, ["--detach", path, local])
    entry.ref = `pr ${opts.pr}`
  } else if (opts.branch) {
    const b = opts.branch
    const local = await git.run(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`], mirror, {
      check: false,
    })
    const remote = await git.run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${b}`], mirror, {
      check: false,
    })
    if (local.code === 0) await addWorktree(mirror, path, [path, b])
    else if (remote.code === 0) {
      await addWorktree(mirror, path, ["--track", "-b", b, path, `origin/${b}`], { made: b })
    } else {
      const start = await resolveRef(mirror, opts.from ?? `origin/${await defaultBranch(repo, mirror)}`)
      await addWorktree(mirror, path, ["--no-track", "-b", b, path, start], { made: b })
      markMadeHere(root, name, b)
    }
    entry.ref = `branch ${b}`
  } else {
    const ref = opts.ref ?? (await defaultBranch(repo, mirror))
    await addWorktree(mirror, path, ["--detach", path, await resolveRef(mirror, ref)])
    entry.ref = ref
  }
  if (opts.standing) entry.standing = true
  if (!opts.standing) {
    const linked = linkLocalFiles(repo, path)
    if (linked.length) notes.push(`linked your local files: ${linked.join(", ")}`)
    const missing = repo.localFiles.filter((f) => !existsSync(join(localFilesDir(repo), f)))
    if (missing.length)
      notes.push(
        `local files you have not stored yet: ${missing.join(", ")} (wh repos local-files ${repo.name} --from <folder>)`,
      )
  }
  const state = readState(root)
  state[id] = entry
  writeState(root, state)
  if (opts.record) attach(root, id, opts.record)
  if (opts.install !== false && (repo.install || (repo.codegen && repo.codegenOn === "new"))) {
    startInstall(root, id, path, repo)
    const unpinned = pinsWithoutMise(path)
    if (unpinned) notes.push(unpinnedNote(unpinned))
  }
  const made = (await list(root, cfg)).find((w) => w.id === id)
  if (!made) throw new WorktreeError(`${id} was not created`)
  return made
}

/** The standing worktree of a repo, created or moved to the latest default branch (only while clean). */
export async function standing(
  root: string,
  cfg: Ops,
  repo: Repo,
  opts: {
    fetch?: boolean
    requested?: boolean
    maxAgeMs?: number
    paths?: string[]
    history?: clones.History
  } = {},
): Promise<string> {
  if (sandbox.on()) return clones.standing(root, cfg, repo, opts)
  if (opts.paths?.length || opts.history) throw new WorktreeError(FAST_ONLY)
  const mirror = await ensureMirror(repo, opts)
  const branch = await defaultBranch(repo, mirror)
  const slug = branch.toLowerCase().replaceAll(/[^a-z0-9._-]+/g, "-")
  const id = `${repo.name}/${slug}`
  const path = wtPath(root, repo.name, slug)
  if (!existsSync(path)) {
    await create(root, cfg, id, { ref: branch, standing: true, install: false, requested: opts.requested })
    return `${id}: created at origin/${branch}`
  }
  if ((await ownChanges(path)).length) return `${id}: has local changes, left as it is`
  const head = (await git.run(["rev-parse", "HEAD"], path)).stdout.trim()
  const tip = await resolveRef(mirror, branch)
  if (head === tip) return `${id}: up to date`
  const onBranch = (await git.run(["symbolic-ref", "-q", "HEAD"], path, { check: false })).code === 0
  if (onBranch) return `${id}: on a branch, left as it is`
  await git.run(["checkout", "--quiet", "--detach", tip], path)
  return `${id}: moved to origin/${branch} (${tip.slice(0, 8)})`
}

/** The background `wh sync` skips the fetch of a mirror fetched this recently (by `wh wt new`, or a sync). */
export const SYNC_FETCH_AGE_MS = 600_000

/**
 * Fetch every url repo's mirror and refresh standing worktrees; prune old trash. Notes for each. `maxAgeMs` skips
 * the fetch of a mirror fetched more recently than that.
 */
export async function sync(root: string, cfg: Ops, opts: { maxAgeMs?: number } = {}): Promise<string[]> {
  if (sandbox.on()) return ["a sandbox keeps no mirrors: nothing to sync"]
  const notes: string[] = []
  for (const repo of cfg.repos.filter((r) => r.kind === "url")) {
    if (repo.clone === "on-request" && !mirrored(repo)) {
      notes.push(`${repo.name}: not cloned (clone: on-request)`)
      continue
    }
    try {
      if (repo.standing) notes.push(await standing(root, cfg, repo, { maxAgeMs: opts.maxAgeMs }))
      else {
        await ensureMirror(repo, { maxAgeMs: opts.maxAgeMs })
        notes.push(`${repo.name}: fetched`)
      }
    } catch (error) {
      notes.push(`${repo.name}: ${(error as Error).message.split("\n")[0]}`)
    }
  }
  if (cleanupMode(cfg) === "auto")
    for (const c of await cleanup(root, cfg)) notes.push(`${c.id}: moved to the trash (${c.why})`)
  const pruned = pruneTrash(root)
  if (pruned)
    notes.push(`trash: removed ${pruned} entr${pruned === 1 ? "y" : "ies"} older than ${TRASH_DAYS} days`)
  return notes
}

// ---- cleanup ------------------------------------------------------------------------------------------------

export function cleanupMode(cfg: Ops): "auto" | "suggest" | "off" {
  const v = String(cfg.get("worktrees.cleanup") ?? "auto")
  return v === "suggest" || v === "off" ? v : "auto"
}

export interface Finished {
  id: string
  why: string
}

/** Days since a worktree was last touched: its newest commit, or when it was made here. */
async function idleDays(root: string, w: Worktree): Promise<number> {
  const made = Date.parse(readState(root)[w.id]?.created ?? "") || 0
  const r = await git.run(["log", "-1", "--format=%ct", "HEAD"], w.path, { check: false })
  const commit = (Number(r.stdout.trim()) || 0) * 1000
  const last = Math.max(made, commit)
  return last ? Math.floor((Date.now() - last) / 86_400_000) : 0
}

/**
 * Worktrees that are done with: every record that lists it closed (done or archived), its branch merged (made
 * here, pushed once, the remote branch gone and nothing unpushed), or untouched for `worktrees.stale_days`
 * (default 14) with no record still open. Never a standing worktree, nor one with changes or unpushed commits.
 */
export async function finished(root: string, cfg: Ops): Promise<Finished[]> {
  const out: Finished[] = []
  const stale = cfg.num("worktrees.stale_days", 14)
  const all = records.allRecords(root)
  const status = new Map(all.map((r) => [r.rel(root), r.status]))
  for (const w of await list(root, cfg)) {
    if (w.standing || w.changes || w.unpushed || w.holds?.length || !existsSync(w.path)) continue
    const states = w.records.map((r) => status.get(r) ?? "done")
    const open = states.some((s) => s === "open" || s === "paused")
    if (states.length && !open) {
      out.push({ id: w.id, why: `its record${states.length > 1 ? "s are" : " is"} closed` })
      continue
    }
    if (open) continue
    if (w.branch && w.createdBranch) {
      const repo = urlRepo(cfg, w.repo)
      const remote = await git.run(
        ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${w.branch}`],
        mirrorDir(repo),
        {
          check: false,
        },
      )
      const upstream = await git.run(["config", `branch.${w.branch}.remote`], mirrorDir(repo), {
        check: false,
      })
      if (remote.code !== 0 && upstream.stdout.trim()) {
        out.push({ id: w.id, why: `${w.branch} was merged and deleted on the remote` })
        continue
      }
    }
    const idle = await idleDays(root, w)
    if (stale > 0 && idle >= stale) out.push({ id: w.id, why: `untouched for ${idle} days` })
  }
  return out
}

/** Move every finished worktree to the trash (restorable for 30 days). Returns what went. */
export async function cleanup(root: string, cfg: Ops): Promise<Finished[]> {
  const gone: Finished[] = []
  for (const f of await finished(root, cfg))
    try {
      await remove(root, cfg, f.id)
      gone.push(f)
    } catch {
      // left for the next run, or for the user
    }
  return gone
}

/** Write a worktree's changes (committed on its branch and uncommitted) as a patch into a record's evidence. */
export async function patch(root: string, cfg: Ops, id: string, recordRef: string): Promise<string> {
  const [name, slug] = parseId(id)
  const repo = urlRepo(cfg, name)
  const w = (await list(root, cfg)).find((x) => x.id === id)
  if (!w) throw new WorktreeError(`no worktree ${id}`)
  const r = records.find(root, recordRef)
  const def = `refs/remotes/origin/${await defaultBranch(repo, mirrorDir(repo))}`
  const base = (await git.run(["merge-base", def, "HEAD"], w.path, { check: false })).stdout.trim() || "HEAD"
  await git.run(["add", "--intent-to-add", "--all"], w.path, { check: false })
  const diffText = (await git.run(["diff", "--binary", base], w.path)).stdout
  await git.run(["reset", "--quiet"], w.path, { check: false })
  if (!diffText.trim())
    throw new WorktreeError(`${id} has no changes against ${def.replace("refs/remotes/", "")}`)
  const out = join(r.dir, "evidence", `${name}-${slug}.patch`)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, diffText)
  return out
}

// ---- adopting an existing mirror ------------------------------------------------------------------------------

/**
 * Move an existing bare mirror of a url repo into wheelhouse's place, without cloning again: the mirror goes to the
 * state folder, its worktrees under wt/<name>/ are repaired to point at it, HEAD and the fetch refspec are set the
 * wheelhouse way, leftover local branches nobody has checked out are dropped, and the worktrees are recorded (the
 * one at the default branch as standing; branches as made here, so wh wt push may push them).
 */
export async function adopt(root: string, cfg: Ops, name: string, from: string): Promise<string[]> {
  const repo = urlRepo(cfg, name)
  const dir = mirrorDir(repo)
  const src = paths.expand(from, process.cwd())
  if (mirrored(repo)) throw new WorktreeError(`${name} is mirrored already at ${paths.short(dir)}`)
  if ((await git.run(["rev-parse", "--is-bare-repository"], src, { check: false })).stdout.trim() !== "true")
    throw new WorktreeError(`${src} is not a bare git repository`)
  const out: string[] = []
  const before = (await mirrorWorktrees(src)).filter((w) => !paths.samePath(w.path, src))
  mkdirSync(dirname(dir), { recursive: true })
  try {
    renameSync(src, dir)
  } catch {
    cpSync(src, dir, { recursive: true })
    rmSync(src, { recursive: true, force: true })
  }
  out.push(`moved ${paths.short(src)} to ${paths.short(dir)}`)
  const here = join(wtRoot(root), name)
  const mine = before.filter((w) => paths.isWithin(w.path, here) && existsSync(w.path))
  if (mine.length) await git.run(["worktree", "repair", ...mine.map((w) => w.path)], dir, { check: false })
  await git.run(["worktree", "prune"], dir, { check: false })
  await git.run(["config", "remote.origin.fetch", REMOTE_HEADS], dir)
  const branch = await defaultBranch(repo, dir)
  await git.run(["symbolic-ref", "HEAD", `refs/heads/${branch}`], dir)
  const used = new Set((await mirrorWorktrees(dir)).map((w) => w.branch).filter(Boolean))
  const heads = (await git.run(["for-each-ref", "--format=%(refname:short)", "refs/heads"], dir)).stdout
    .split("\n")
    .filter((h) => h && !used.has(h))
  if (heads.length) {
    await git.run(["update-ref", "--stdin"], dir, {
      input: heads.map((h) => `delete refs/heads/${h}\n`).join(""),
    })
    out.push(`dropped ${heads.length} local branch(es) no worktree uses: ${heads.slice(0, 5).join(", ")}`)
  }
  writeExcludes(dir, repo)
  const state = readState(root)
  const standingSlug = branch.toLowerCase().replaceAll(/[^a-z0-9._-]+/g, "-")
  for (const w of await mirrorWorktrees(dir)) {
    if (!paths.isWithin(w.path, here)) continue
    const slug = paths.relPosix(w.path, here).split("/")[0] as string
    const id = `${name}/${slug}`
    state[id] = {
      created: new Date().toISOString(),
      ...(slug === standingSlug && !w.branch ? { standing: true } : {}),
    }
    if (w.branch) markMadeHere(root, name, w.branch)
    out.push(`${id}: ${w.branch ? `on ${w.branch}` : "detached"}${state[id]?.standing ? " (standing)" : ""}`)
  }
  writeState(root, state)
  return out
}

// ---- install and codegen ------------------------------------------------------------------------------------

const installDir = (root: string, id: string) => join(paths.cacheDir(root), "wt", ...id.split("/"))

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export function stepState(root: string, id: string, step: Step): InstallState | null {
  const d = installDir(root, id)
  if (!existsSync(join(d, `${step}.started`))) return null
  const read = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf-8").trim() : "")
  const rc = read(`${step}.rc`)
  const pid = Number(read(`${step}.pid`))
  return {
    started: read(`${step}.started`),
    done: rc !== "",
    code: rc === "" ? null : Number(rc),
    died: rc === "" && Boolean(pid) && !alive(pid),
    log: join(d, `${step}.log`),
  }
}

/** Files that pin a repo's tool versions (Node, pnpm, ...) for mise. */
const TOOL_FILES = [".tool-versions", ".mise.toml", "mise.toml"]

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/**
 * A step's command, run through `mise exec` when the worktree pins its tools (.tool-versions, mise.toml) and mise
 * is installed: the install then gets the repo's Node, not whichever one the shell has. The worktree's mise config
 * is trusted for this run only (a new worktree is a new path mise has not seen; the install runs the repo's own
 * scripts anyway). Unchanged on Windows and without mise.
 */
export function withPinnedTools(path: string, command: string): string {
  if (process.platform === "win32" || !TOOL_FILES.some((f) => existsSync(join(path, f)))) return command
  if (!paths.which("mise")) return command
  return `MISE_TRUSTED_CONFIG_PATHS=${shQuote(path)} mise exec -- sh -c ${shQuote(command)}`
}

/**
 * The file pinning a worktree's tools when mise is not installed to honour it, else null: the install then runs on
 * whichever Node the shell has (a newer major can break a postinstall), so `wh wt new` and the step's log say so.
 */
export function pinsWithoutMise(path: string): string | null {
  if (process.platform === "win32") return null
  const file = TOOL_FILES.find((f) => existsSync(join(path, f)))
  return file && !paths.which("mise") ? file : null
}

const unpinnedNote = (file: string) =>
  `${file} pins this repo's tools (Node, ...), but mise is not installed, so the install uses the shell's own versions; install mise to get the pinned ones`

/** Run one step's command in the worktree, in the background; output to .cache/wt/<repo>/<slug>/<step>.log. */
export function startStep(root: string, id: string, path: string, step: Step, given: string) {
  const d = installDir(root, id)
  mkdirSync(d, { recursive: true })
  rmSync(join(d, `${step}.rc`), { force: true })
  writeFileSync(join(d, `${step}.started`), new Date().toISOString())
  const logFile = join(d, `${step}.log`)
  const rc = join(d, `${step}.rc`)
  const unpinned = pinsWithoutMise(path)
  const pinned = withPinnedTools(path, given)
  const command = unpinned ? `echo ${shQuote(`wheelhouse: ${unpinnedNote(unpinned)}`)}; ${pinned}` : pinned
  const argv =
    process.platform === "win32"
      ? ["cmd", "/d", "/s", "/c", `(${command}) > "${logFile}" 2>&1 & call echo %errorlevel% > "${rc}"`]
      : ["sh", "-c", `(${command}) > '${logFile}' 2>&1; echo $? > '${rc}'`]
  try {
    const proc = Bun.spawn(argv, {
      cwd: path,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    })
    writeFileSync(join(d, `${step}.pid`), String(proc.pid))
    proc.unref()
  } catch (error) {
    writeFileSync(logFile, `could not start: ${(error as Error).message}\n`)
    writeFileSync(rc, "127\n")
  }
}

/** Install (and codegen, with `codegen_on: new`) in a new worktree, in the background. */
export function startInstall(root: string, id: string, path: string, repo: Repo) {
  const steps = [repo.install, repo.codegenOn === "new" ? repo.codegen : null].filter(Boolean).join(" && ")
  if (steps) startStep(root, id, path, "install", steps)
}

/**
 * `wh wt run`: run a worktree's install or codegen now, in the background, and wait up to `waitMs` for it. A
 * running one is waited on, not started twice. Returns its state (not done: still running in the background).
 */
export async function runStep(
  root: string,
  cfg: Ops,
  id: string,
  step: Step,
  waitMs = 0,
): Promise<InstallState> {
  if (sandbox.on()) throw new WorktreeError("a sandbox installs nothing: its clones are for reading code")
  const [name] = parseId(id)
  const repo = urlRepo(cfg, name)
  const w = (await list(root, cfg)).find((x) => x.id === id)
  if (!w) throw new WorktreeError(`no worktree ${id}`)
  const command = step === "install" ? repo.install : repo.codegen
  if (!command) throw new WorktreeError(`${name} has no ${step} command in repos.yaml`)
  const now = stepState(root, id, step)
  if (!now || now.done || now.died) startStep(root, id, w.path, step, command)
  const until = Date.now() + waitMs
  for (;;) {
    const s = stepState(root, id, step) as InstallState
    if (s.done || s.died || Date.now() >= until) return s
    await Bun.sleep(500)
  }
}

// ---- push ---------------------------------------------------------------------------------------------------

const ERROR_LINE = /\bERROR\b|\berror:|✗|✖|\bFAIL(?:ED|URE)?\b/
const GIT_PUSH_NOISE = /^(?:error: failed to push some refs|To \S+$|hint:)/

/**
 * Why a push failed, in the words of whoever refused it: a pre-push hook (or the remote's) prints its reasons
 * before git's own last line. The lines that look like errors, else the last 15 lines, trimmed; git's closing
 * line last.
 */
export function pushFailure(stderr: string): string {
  const lines = stderr
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
  const last = lines.at(-1) ?? ""
  const told = lines.filter((l) => !GIT_PUSH_NOISE.test(l.trim()))
  const errors = told.filter((l) => ERROR_LINE.test(l))
  const shown = (errors.length ? errors : told.slice(-15)).slice(0, 15)
  if (last && !shown.includes(last)) shown.push(last)
  return shown
    .map((l) => `  ${l.trim().slice(0, 300)}`)
    .join("\n")
    .slice(0, 4000)
}

/** Push a branch made here: fetch, rebase on its remote branch when there is one, push without force. */
export async function push(root: string, cfg: Ops, id: string, retries = 3): Promise<string> {
  if (sandbox.on())
    throw new WorktreeError(
      "a sandbox pushes no code: plan the change here and hand it off to a local session",
    )
  const [name] = parseId(id)
  const repo = urlRepo(cfg, name)
  const w = (await list(root, cfg)).find((x) => x.id === id)
  if (!w) throw new WorktreeError(`no worktree ${id}`)
  if (!w.branch)
    throw new WorktreeError(`${id} is detached: make a branch in it first (git switch -c <name>)`)
  if (!w.createdBranch)
    throw new WorktreeError(
      `${w.branch} was not created here: push it yourself if you mean to (git push asks first)`,
    )
  // Uncommitted work stays in the worktree: only commits are pushed, and the rebase below stashes and restores
  // the edits around itself. A merge or rebase half done is another matter.
  const busy = await git.inProgress(w.path)
  if (busy) throw new WorktreeError(`${id} has a ${busy} in progress: finish or abort it first`)
  const mirror = mirrorDir(repo)
  for (let attempt = 1; attempt <= retries; attempt++) {
    await git.remote(["fetch", "--quiet", "origin"], mirror, repo.url as string, { timeoutMs: 600_000 })
    const remote = await git.run(
      ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${w.branch}`],
      w.path,
      {
        check: false,
      },
    )
    // Rebase only when the remote branch has commits HEAD lacks: a remote branch that is missing or already in
    // HEAD's history is pushed onto as it is, so nothing (a merge of the default branch above all) is rewritten.
    const behind =
      remote.code === 0 &&
      (
        await git.run(["merge-base", "--is-ancestor", `refs/remotes/origin/${w.branch}`, "HEAD"], w.path, {
          check: false,
        })
      ).code !== 0
    if (behind) {
      // --rebase-merges: a merge of the default branch into this one stays a merge (plain rebase flattens it).
      const r = await git.run(
        ["rebase", "--quiet", "--rebase-merges", "--autostash", `origin/${w.branch}`],
        w.path,
        { check: false, timeoutMs: 300_000 },
      )
      if (r.code !== 0) {
        await git.run(["rebase", "--abort"], w.path, { check: false })
        const stuck = await git.inProgress(w.path)
        throw new WorktreeError(
          `not pushed: origin/${w.branch} has commits this branch lacks, and rebasing onto them conflicts${w.changes ? " (or would overwrite an uncommitted file)" : ""}. ${stuck ? `The ${stuck} could not be aborted: finish or abort it in ${paths.short(w.path)}.` : "The rebase was aborted; the worktree is as it was."} Bring in origin/${w.branch} by hand (git rebase --rebase-merges origin/${w.branch}, or merge it), then push again`,
        )
      }
    }
    // The repo's own hooks may not scan for credentials; nothing leaves before this scan passes.
    const findings = await githooks.scanBranchPush(root, w.path, w.branch)
    if (findings.length)
      throw new WorktreeError(
        `not pushed: the commits add credential-shaped values or never-mention terms:\n${findings
          .slice(0, 10)
          .map((f) => `  ${f.file}:${f.line} (${f.kind})`)
          .join(
            "\n",
          )}\nRemove them from the commits (rotate a real credential); a known false positive takes wheelhouse:allow on its line.`,
      )
    const p = await git.remote(["push", "--quiet", "-u", "origin", w.branch], w.path, repo.url as string, {
      check: false,
      timeoutMs: 600_000,
    })
    if (p.code === 0) {
      const head = (await git.run(["rev-parse", "--short", "HEAD"], w.path)).stdout.trim()
      const left = (await git.status(w.path).catch(() => [])).length
      return `pushed ${w.branch} (${head})${left ? `; ${left} uncommitted change(s) stay in the worktree, not pushed` : ""}`
    }
    if (git.needsAuth(p.stderr)) throw new WorktreeError(git.authHint(repo.url as string))
    if (!/non-fast-forward|fetch first|rejected/i.test(p.stderr) || attempt === retries)
      throw new WorktreeError(`push failed:\n${pushFailure(p.stderr)}`)
  }
  throw new WorktreeError("push failed")
}

// ---- removal, trash, restore --------------------------------------------------------------------------------

export const trashDir = (root: string) => join(paths.cacheDir(root), "trash")

interface TrashMeta {
  id: string
  at: string
  head: string
  branch: string | null
  unpushed: number
  files: string[]
}

function run(cmd: string[], cwd: string, input?: string): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(cmd, {
    cwd,
    env: { ...process.env },
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  })
  return { code: r.exitCode ?? 1, out: r.stdout.toString(), err: r.stderr.toString() }
}

function heavyEntry(rel: string): boolean {
  return rel
    .replace(/\/$/, "")
    .split("/")
    .some((part) => HEAVY.has(part))
}

/** Save everything a worktree holds that its remote does not, into a new trash folder. Returns that folder. */
async function saveToTrash(root: string, w: Worktree): Promise<string> {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-").slice(0, 19)
  const dir = join(trashDir(root), `${stamp}-${w.repo}-${w.slug}`)
  mkdirSync(dir, { recursive: true })
  const files: string[] = []
  const changes = (await git.run(["diff", "--binary", "HEAD"], w.path)).stdout
  if (changes) {
    writeFileSync(join(dir, "changes.patch"), changes)
    files.push("changes.patch")
  }
  const lists: [string, string[]][] = [
    ["untracked.tar", ["ls-files", "-z", "--others", "--exclude-standard"]],
    ["ignored.tar", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]],
  ]
  for (const [tar, args] of lists) {
    const names = (await git.run(args, w.path)).stdout
      .split("\0")
      .filter(Boolean)
      .filter((n) => !heavyEntry(n))
    if (!names.length) continue
    const r = run(["tar", "-cf", join(dir, tar), "--null", "-T", "-"], w.path, `${names.join("\0")}\0`)
    if (r.code !== 0) throw new WorktreeError(`could not save ${tar}: ${r.err.trim().split("\n")[0]}`)
    files.push(tar)
  }
  if (w.unpushed) {
    await git.run(
      ["bundle", "create", "--quiet", join(dir, "unpushed.bundle"), "HEAD", "--not", "--remotes"],
      w.path,
    )
    files.push("unpushed.bundle")
  }
  const meta: TrashMeta = {
    id: w.id,
    at: new Date().toISOString(),
    head: w.head ?? "",
    branch: w.branch,
    unpushed: w.unpushed,
    files,
  }
  writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 1)}\n`)
  return dir
}

/** Remove a worktree after saving it to the trash. Refuses unpushed commits unless forced. */
export async function remove(
  root: string,
  cfg: Ops,
  id: string,
  opts: { force?: boolean } = {},
): Promise<string> {
  if (sandbox.on()) {
    clones.remove(root, id)
    return wtPath(root, ...parseId(id))
  }
  const [name] = parseId(id)
  const repo = urlRepo(cfg, name)
  const w = (await list(root, cfg)).find((x) => x.id === id)
  if (!w) throw new WorktreeError(`no worktree ${id}`)
  // Removing this folder would take another checkout with it (an ops repo's records/ mount), with its own work.
  if (w.holds?.length)
    throw new WorktreeError(
      `${id} holds another worktree of the mirror (${w.holds.map((p) => paths.short(p)).join(", ")}): remove that one first (git worktree remove <path>, after checking it has nothing unpushed)`,
    )
  if (w.unpushed && !opts.force)
    throw new WorktreeError(
      `${id} has ${w.unpushed} commit(s) no remote branch has: push them (wh wt push), or --force to keep them only in the trash`,
    )
  const saved = await saveToTrash(root, w)
  await git.run(["worktree", "remove", "--force", w.path], mirrorDir(repo))
  writeState(root, Object.fromEntries(Object.entries(readState(root)).filter(([k]) => k !== id)))
  rmSync(installDir(root, id), { recursive: true, force: true })
  return saved
}

export function trash(root: string): (TrashMeta & { dir: string; name: string })[] {
  const d = trashDir(root)
  if (!existsSync(d)) return []
  const out: (TrashMeta & { dir: string; name: string })[] = []
  for (const name of readdirSync(d).toSorted()) {
    try {
      const meta = JSON.parse(readFileSync(join(d, name, "meta.json"), "utf-8")) as TrashMeta
      out.push({ ...meta, dir: join(d, name), name })
    } catch {
      // not a trash entry
    }
  }
  return out
}

export function pruneTrash(root: string, days = TRASH_DAYS, now = Date.now()): number {
  let n = 0
  for (const t of trash(root))
    if (now - new Date(t.at).getTime() > days * 86_400_000) {
      rmSync(t.dir, { recursive: true, force: true })
      n++
    }
  return n
}

/** Bring a removed worktree back from the trash, at its old place. */
export async function restore(root: string, cfg: Ops, name: string): Promise<string> {
  const t = trash(root).find((x) => x.name === name || x.name.endsWith(name))
  if (!t) throw new WorktreeError(`no trash entry ${name} (wh wt trash lists them)`)
  const [repoName, slug] = parseId(t.id)
  const repo = urlRepo(cfg, repoName)
  const mirror = await ensureMirror(repo, { fetch: false })
  const path = wtPath(root, repoName, slug)
  if (existsSync(path))
    throw new WorktreeError(`${paths.short(path)} exists: remove it or rename the trash entry's id`)
  if (t.files.includes("unpushed.bundle"))
    await git.run(
      ["fetch", "--quiet", join(t.dir, "unpushed.bundle"), `HEAD:refs/wheelhouse/restore/${slug}`],
      mirror,
    )
  mkdirSync(dirname(path), { recursive: true })
  const branchExists =
    t.branch &&
    (await git.run(["rev-parse", "--verify", "--quiet", `refs/heads/${t.branch}`], mirror, { check: false }))
      .code === 0
  if (t.branch && !branchExists)
    await addWorktree(mirror, path, ["-b", t.branch, path, t.head], { made: t.branch })
  else if (t.branch) {
    await addWorktree(mirror, path, [path, t.branch])
    await git.run(["reset", "--quiet", "--hard", t.head], path)
  } else await addWorktree(mirror, path, ["--detach", path, t.head])
  await git.run(["update-ref", "-d", `refs/wheelhouse/restore/${slug}`], mirror, { check: false })
  if (t.files.includes("changes.patch")) {
    const r = await git.run(["apply", "--binary", join(t.dir, "changes.patch")], path, { check: false })
    if (r.code !== 0)
      throw new WorktreeError(
        `restored ${t.id} at ${t.head.slice(0, 8)}, but the patch did not apply: ${join(t.dir, "changes.patch")}`,
      )
  }
  for (const tar of ["untracked.tar", "ignored.tar"])
    if (t.files.includes(tar)) run(["tar", "-xf", join(t.dir, tar)], path)
  rmSync(t.dir, { recursive: true, force: true })
  const state = readState(root)
  state[t.id] = { created: new Date().toISOString(), ref: t.branch ? `branch ${t.branch}` : t.head }
  writeState(root, state)
  return path
}

// ---- history without a worktree -----------------------------------------------------------------------------

async function mirrorFor(cfg: Ops, name: string, fetch = false): Promise<{ repo: Repo; mirror: string }> {
  const repo = urlRepo(cfg, name)
  const mirror = await ensureMirror(repo, { fetch })
  return { repo, mirror }
}

/**
 * Where to read `refs` of a repo, and their commits: the mirror, or in a sandbox a clone that holds them (for a
 * range, with the history between the first two). An undefined ref is the default branch.
 */
async function source(
  cfg: Ops,
  name: string,
  refs: (string | undefined)[],
  range = false,
): Promise<{ repo: Repo; dir: string; revs: string[] }> {
  if (sandbox.on()) return clones.holding(cfg.root, cfg, name, refs, range)
  const { repo, mirror } = await mirrorFor(cfg, name)
  const revs: string[] = []
  for (const r of refs) revs.push(await rev(repo, mirror, r))
  return { repo, dir: mirror, revs }
}

/** A log range ("a..b", "a...b", or one ref) as the refs to resolve, and whether it is a range. */
function rangeRefs(range?: string): { refs: (string | undefined)[]; isRange: boolean } {
  if (range?.includes("..")) {
    const [a, b] = range.split(/\.{2,3}/)
    return { refs: [a, b || undefined], isRange: true }
  }
  return { refs: [range], isRange: false }
}

async function logSpec(cfg: Ops, name: string, range?: string): Promise<{ dir: string; spec: string }> {
  const { refs, isRange } = rangeRefs(range)
  const { dir, revs } = await source(cfg, name, refs, isRange)
  return { dir, spec: isRange ? `${revs[0]}..${revs[1]}` : (revs[0] as string) }
}

/** A ref, the default branch when none, or `pr/<N>` (fetched from the code host when not here yet). */
async function rev(repo: Repo, mirror: string, ref?: string): Promise<string> {
  const pr = ref ? /^(?:pr\/|#)(\d+)$/.exec(ref) : null
  if (pr) {
    const local = `refs/remotes/origin/pr/${pr[1]}`
    const have = await git.run(["rev-parse", "--verify", "--quiet", `${local}^{commit}`], mirror, {
      check: false,
    })
    if (have.code === 0) return have.stdout.trim()
    const theirs = prRefPattern(repo).replaceAll("{n}", pr[1] as string)
    const f = await git.remote(
      ["fetch", "--quiet", "origin", `+${theirs}:${local}`],
      mirror,
      repo.url as string,
      {
        check: false,
        timeoutMs: 300_000,
      },
    )
    if (f.code !== 0) throw new WorktreeError(`cannot fetch pull request ${pr[1]} (${theirs})`)
    return resolveRef(mirror, local)
  }
  return ref ? resolveRef(mirror, ref) : resolveRef(mirror, await defaultBranch(repo, mirror))
}

export interface LogEntry {
  sha: string
  date: string
  author: string
  subject: string
  /** The pull request number in the subject ("… (#123)", "Merge pull request #123"), when there is one. */
  pr: number | null
}

const PR_IN_SUBJECT = /(?:\(#(\d+)\)\s*$|^Merge pull request #(\d+)|!(\d+)\)?\s*$)/

/** Commits as data, for `wh repos log --json`. */
export async function logEntries(
  cfg: Ops,
  name: string,
  range?: string,
  limit = 30,
  opts: { path?: string; firstParent?: boolean } = {},
): Promise<LogEntry[]> {
  const { dir, spec } = await logSpec(cfg, name, range)
  const args = ["log", "--format=%H%x1f%ad%x1f%an%x1f%s", "--date=short", `-n${limit}`]
  if (opts.firstParent) args.push("--first-parent")
  args.push(spec)
  if (opts.path) args.push("--", opts.path)
  return (await git.run(args, dir)).stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", date = "", author = "", subject = ""] = line.split("\u001F")
      const m = PR_IN_SUBJECT.exec(subject)
      const n = m ? Number(m[1] ?? m[2] ?? m[3]) : Number.NaN
      return { sha, date, author, subject, pr: Number.isFinite(n) ? n : null }
    })
}

export async function log(
  cfg: Ops,
  name: string,
  range?: string,
  limit = 30,
  path?: string,
  firstParent = false,
): Promise<string> {
  const { dir, spec } = await logSpec(cfg, name, range)
  const args = ["log", "--format=%h %ad %an  %s", "--date=short", `-n${limit}`]
  if (firstParent) args.push("--first-parent")
  args.push(spec)
  if (path) args.push("--", path)
  return (await git.run(args, dir)).stdout
}

export async function diff(
  cfg: Ops,
  name: string,
  range: string,
  path?: string,
  stat = false,
): Promise<string> {
  const [a, b] = range.split(/\.{2,3}/)
  if (!a) throw new WorktreeError("give a range: <from>..<to>")
  const { dir, revs } = await source(cfg, name, [a, b || undefined])
  const args = ["diff", ...(stat ? ["--stat"] : []), revs[0] as string, revs[1] as string]
  if (path) args.push("--", path)
  return (await git.run(args, dir, { timeoutMs: 300_000 })).stdout
}

export async function show(cfg: Ops, name: string, spec: string): Promise<string> {
  const i = spec.indexOf(":")
  const ref = i > 0 ? spec.slice(0, i) : undefined
  const path = i === -1 ? spec : spec.slice(i + 1)
  const { dir, revs } = await source(cfg, name, [ref])
  const r = await git.run(["show", `${revs[0]}:${path}`], dir, { check: false, timeoutMs: 120_000 })
  if (r.code !== 0) throw new WorktreeError(`${path} is not in ${name} at ${ref ?? "the default branch"}`)
  return r.stdout
}

/** CODEOWNERS rules (last matching wins), and the owners of `path`. */
export function codeowners(text: string, path: string): string[] {
  let found: string[] = []
  const rel = path.replace(/^\/+/, "")
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim()
    if (!line) continue
    const [pattern, ...who] = line.split(/\s+/)
    if (pattern && matchAny([pattern], rel)) found = who
  }
  return found
}

export async function owners(
  cfg: Ops,
  name: string,
  path: string,
  ref?: string,
): Promise<{ file: string | null; owners: string[] }> {
  const { dir, revs } = await source(cfg, name, [ref])
  const at = revs[0] as string
  for (const file of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS"]) {
    const r = await git.run(["show", `${at}:${file}`], dir, { check: false, timeoutMs: 120_000 })
    if (r.code === 0) return { file, owners: codeowners(r.stdout, path) }
  }
  return { file: null, owners: [] }
}

export async function search(
  cfg: Ops,
  name: string,
  pattern: string,
  ref?: string,
  limit = 200,
  fixed = false,
): Promise<string> {
  const { dir, revs } = await source(cfg, name, [ref])
  const at = revs[0] as string
  // A sandbox's clone is blobless: grepping a commit would download every file in it. Its checkout has the files.
  let inCheckout = false
  if (sandbox.on()) {
    const head = (await git.run(["rev-parse", "HEAD"], dir)).stdout.trim()
    if (head !== at)
      throw new WorktreeError(
        `in a sandbox, search reads a clone's checkout: make one at ${ref ?? "the default branch"} (wh wt new ${name}/<slug> --ref ${ref ?? "<ref>"}), or grep in ${paths.short(dir)}`,
      )
    inCheckout = true
  }
  const r = await git.run(
    ["grep", "-n", "-I", "--full-name", ...(fixed ? ["-F"] : []), "-e", pattern, ...(inCheckout ? [] : [at])],
    dir,
    {
      check: false,
      timeoutMs: 120_000,
    },
  )
  if (r.code > 1) throw new WorktreeError(r.stderr.trim().split("\n")[0] ?? "git grep failed")
  const lines = r.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => (inCheckout ? l : l.slice(at.length + 1)))
  return [...lines.slice(0, limit), ...(lines.length > limit ? [`… ${lines.length - limit} more`] : [])].join(
    "\n",
  )
}
