// The records branch (decision 0011): records live on an orphan branch, `records`, mounted at records/ with
// `git worktree add`. This module mounts it, moves an older repo's records off main, saves (autosave), and
// publishes only what is shared:
//
//   save      commit changed record files after the scan (every record, private ones too; never pushes)
//   push      fetch; rebase on origin/records; build ONE commit on top of origin/records that holds exactly the
//             shared units as they are at HEAD; push it without force (retry when someone pushed in between);
//             rebase the local branch onto it, so published commits fall away and private ones stay
//   pull      fetch and rebase on origin/records, so teammates' records arrive
//
// A unit is a record folder (investigations/<dir>, workstreams/<dir>, reports/<dir>) or a top-level entry that is
// not a record (signals/, .github/, README.md, a file directly under a kind folder). A record is shared unless its
// main file says `share: false`; one that is already on origin stays shared. Units listed in
// `records.publish_confirm` publish only with a push someone asked for, never the stop hook's automatic one.
//
// The branch is `records` unless `records.branch` names another (an ops repo that already had a records branch
// under another name); it is always mounted at records/.

import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { tryOps, writeOpsYaml } from "./config.ts"
import type { Ops } from "./config.ts"
import * as git from "./git.ts"
import * as paths from "./paths.ts"
import * as records from "./records.ts"
import { checkReports } from "./site.ts"
import { RECORD_PUSH_ENV, parseAdded, scanAdded } from "./githooks.ts"
import { matchAny } from "./globs.ts"
import { optionsFor, scanFiles } from "./scan.ts"
import type { FileFinding } from "./scan.ts"
import { setFrontMatterKey, splitFrontMatter } from "./yaml.ts"

export { DEFAULT_BRANCH, branchName } from "./records.ts"
export const REMOTE = "origin"
const { branchName } = records

const branchOf = (root: string) => branchName(tryOps(root))
const remoteRefOf = (branch: string) => `refs/remotes/${REMOTE}/${branch}`

export class ShareError extends Error {
  override name = "ShareError"
}

/** Records on the records branch (ops.yaml `records: branch`), as opposed to tracked on main (0.3 and before). */
export function branchLayout(cfg: Ops | null): boolean {
  return cfg?.ops.records === "branch"
}

// ---- locking ------------------------------------------------------------------------------------------------

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * An exclusive lock file holding the owner's pid. It is broken when the owner is gone, or, whatever the owner,
 * after `staleMs` (a push holds it through fetch, rebase and push, each allowed two minutes).
 */
export async function withLock<T>(
  file: string,
  fn: () => Promise<T>,
  staleMs = 1_800_000,
  waitMs = 20_000,
): Promise<T> {
  let fd: number | null = null
  const until = Date.now() + waitMs
  for (let i = 0; fd === null && (i === 0 || Date.now() < until); i++) {
    try {
      fd = openSync(file, "wx")
      writeFileSync(fd, String(process.pid))
    } catch {
      try {
        const age = Date.now() - statSync(file).mtimeMs
        const owner = Number(readFileSync(file, "utf-8").trim())
        // A lock just created may not hold its pid yet: give it a moment before calling its owner gone.
        if (age > staleMs || (age > 2000 && !alive(owner))) unlinkSync(file)
      } catch {
        // gone already
      }
      await Bun.sleep(200)
    }
  }
  if (fd === null) throw new ShareError(`${basename(file)} is held by another process`)
  try {
    return await fn()
  } finally {
    closeSync(fd)
    try {
      unlinkSync(file)
    } catch {
      // already removed
    }
  }
}

const lockFile = (root: string) => join(paths.cacheDir(root), "records.lock")
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

// ---- mounting ----------------------------------------------------------------------------------------------

/**
 * `interrupted`: records/ is detached in the middle of a rebase of the records branch (a push or pull that stopped
 * halfway). `recover` clears it; a real `wrong-branch` is someone's checkout and is left to them.
 */
export type MountState = "mounted" | "missing" | "not-worktree" | "wrong-branch" | "interrupted"

const same = (a: string, b: string) =>
  process.platform === "win32"
    ? paths.canonical(a).toLowerCase() === paths.canonical(b).toLowerCase()
    : paths.canonical(a) === paths.canonical(b)

export async function mountState(root: string): Promise<MountState> {
  const rec = records.recordsDir(root)
  if (!existsSync(rec)) return "missing"
  const top = await git.toplevel(rec)
  if (!top || same(top, root)) return "not-worktree"
  const head = (await git.run(["rev-parse", "--abbrev-ref", "HEAD"], rec, { check: false })).stdout.trim()
  const branch = branchOf(root)
  if (head === branch) return "mounted"
  if (head === "HEAD" && (await rebasingBranch(rec)) === branch) return "interrupted"
  return "wrong-branch"
}

/** A file under records/'s git dir (`rebase-merge`, `MERGE_HEAD`), as an absolute path; "" when git can't say. */
async function gitPath(rec: string, name: string): Promise<string> {
  const p = (await git.run(["rev-parse", "--git-path", name], rec, { check: false })).stdout.trim()
  return p ? paths.expand(p, rec) : ""
}

/** The branch a rebase in progress was started on (its `head-name`), or null. */
async function rebasingBranch(rec: string): Promise<string | null> {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    try {
      return readFileSync(await gitPath(rec, `${dir}/head-name`), "utf-8")
        .trim()
        .replace(/^refs\/heads\//, "")
    } catch {
      // not this kind of rebase
    }
  }
  return null
}

async function hasRef(root: string, ref: string): Promise<boolean> {
  return (await git.run(["rev-parse", "--verify", "--quiet", ref], root, { check: false })).code === 0
}

/**
 * Whether records can be published: asked of records/ when it exists, since that is where fetch and push run. A
 * worktree shares the ops repo's remotes; a standalone clone at records/ (a sandbox whose ops repo is a plain
 * copy, without .git) has its own.
 */
export async function hasRemote(root: string): Promise<boolean> {
  const rec = records.recordsDir(root)
  const dir = existsSync(rec) ? rec : root
  return (await git.run(["remote", "get-url", REMOTE], dir, { check: false })).code === 0
}

/** How long a records push may take: `records.push_timeout` seconds (a relay that waits for approval needs more). */
export function pushTimeoutMs(cfg: Ops | null): number {
  return Math.max(10, cfg?.num("records.push_timeout", 120) ?? 120) * 1000
}

/** The GitHub login of `gh`, when it is installed and logged in; asked once per process. */
let ghLoginCache: string | null | undefined
async function ghLogin(): Promise<string | null> {
  if (ghLoginCache !== undefined) return ghLoginCache
  ghLoginCache = null
  if (!paths.which("gh")) return null
  try {
    const p = Bun.spawn(["gh", "api", "user", "--jq", ".login"], {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
    })
    const timer = setTimeout(() => p.kill(), 5000)
    const out = (await new Response(p.stdout).text()).trim()
    clearTimeout(timer)
    if ((await p.exited) === 0 && /^[\w-]+$/.test(out)) ghLoginCache = out
  } catch {
    // no login: the plain fallback below
  }
  return ghLoginCache
}

/**
 * Environment for commits made by wheelhouse itself when git has no identity (a fresh machine, CI): the GitHub
 * login and its noreply address when `gh` knows one, never an address guessed from the host name.
 */
async function identityEnv(cwd: string): Promise<Record<string, string>> {
  const name = (await git.run(["config", "user.name"], cwd, { check: false })).stdout.trim()
  const email = (await git.run(["config", "user.email"], cwd, { check: false })).stdout.trim()
  if (name && email) return {}
  const login = await ghLogin()
  const fallbackName = name || login || "wheelhouse"
  const fallbackEmail =
    email || (login ? `${login}@users.noreply.github.com` : "wheelhouse@users.noreply.github.com")
  return {
    GIT_AUTHOR_NAME: fallbackName,
    GIT_AUTHOR_EMAIL: fallbackEmail,
    GIT_COMMITTER_NAME: fallbackName,
    GIT_COMMITTER_EMAIL: fallbackEmail,
  }
}

const README = (name: string, branch: string) => `# Records of ${name}

This branch holds the records of the \`${name}\` ops repo: investigations, workstreams, reports and their
sessions and evidence. It shares no history with the default branch, and is mounted at \`records/\` there with
\`git worktree add records ${branch}\` (\`wh doctor --fix\` does it).

Records whose main file says \`share: false\` never leave the machine they were written on; \`wh record push\`
publishes the rest.
`

/** Create the records branch with one commit (a README), without checking anything out. */
async function createBranch(root: string, name: string, branch: string): Promise<void> {
  const env = await identityEnv(root)
  const blob = (
    await git.run(["hash-object", "-w", "--stdin"], root, { input: README(name, branch) })
  ).stdout.trim()
  const tree = (await git.run(["mktree"], root, { input: `100644 blob ${blob}\tREADME.md\n` })).stdout.trim()
  const commit = (await git.run(["commit-tree", tree, "-m", "records: start"], root, { env })).stdout.trim()
  await git.run(["update-ref", `refs/heads/${branch}`, commit, ""], root)
}

export function ensureIgnored(root: string, entries = ["/records/"]): string[] {
  const f = join(root, ".gitignore")
  const text = existsSync(f) ? readFileSync(f, "utf-8") : ""
  const lines = new Set(text.split(/\r?\n/))
  const missing = entries.filter((e) => !lines.has(e))
  if (missing.length) writeFileSync(f, `${text.replace(/\n*$/, text ? "\n" : "")}${missing.join("\n")}\n`)
  return missing
}

/**
 * Mount records/ on the records branch: from origin/records when the remote has it, else a new branch. Refuses
 * when records/ holds files tracked on this branch (that is `migrate`).
 */
/** Where `branch` is checked out in another worktree of the ops repo, if anywhere. */
async function checkedOutAt(root: string, branch: string): Promise<string | null> {
  const list = (await git.run(["worktree", "list", "--porcelain"], root, { check: false })).stdout
  let path = ""
  for (const line of list.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9)
    else if (line === `branch refs/heads/${branch}` && path) return path
  }
  return null
}

export async function mount(root: string, opts: { fetch?: boolean } = {}): Promise<string> {
  const BRANCH = branchOf(root)
  const state = await mountState(root)
  if (state === "mounted") return "records/ is already mounted"
  if (state === "interrupted") {
    const note = await recover(root, { force: true })
    if ((await mountState(root)) === "mounted") return note ?? "records/ is mounted again"
    throw new ShareError(note ?? "records/ is stuck in a rebase that could not be cleared")
  }
  if (state === "wrong-branch")
    throw new ShareError(
      `records/ is a checkout of another branch; switch it back with \`git -C records switch ${BRANCH}\``,
    )
  const rec = records.recordsDir(root)
  // The branch already checked out in a worktree elsewhere (an older layout, e.g. reports/): move it here.
  const elsewhere = await checkedOutAt(root, BRANCH)
  if (elsewhere && !paths.samePath(elsewhere, rec)) {
    if (existsSync(rec) && readdirSync(rec).some((n) => n !== ".DS_Store"))
      throw new ShareError(
        `${BRANCH} is checked out at ${elsewhere}, and records/ is not empty: move one of them aside first`,
      )
    rmSync(rec, { recursive: true, force: true })
    await git.run(["worktree", "move", elsewhere, rec], root)
    ensureIgnored(root)
    return `moved the ${BRANCH} worktree from ${paths.short(elsewhere)} to records/`
  }
  if (state === "not-worktree") {
    const tracked = (await git.run(["ls-files", "--", "records"], root, { check: false })).stdout.trim()
    const left = existsSync(rec) ? readdirSync(rec).filter((n) => n !== ".gitkeep" && n !== ".DS_Store") : []
    if (tracked && tracked !== "records/.gitkeep")
      throw new ShareError(
        "records/ is tracked on this branch: `wh record migrate` moves it to the records branch",
      )
    if (left.length)
      throw new ShareError(`records/ holds files that are not on any branch: ${left.slice(0, 3).join(", ")}`)
    if (tracked) await git.run(["rm", "-q", "--cached", "--", "records/.gitkeep"], root)
    rmSync(rec, { recursive: true, force: true })
  }
  let how = "a new records branch"
  if (!(await hasRef(root, `refs/heads/${BRANCH}`))) {
    if (opts.fetch !== false && (await hasRemote(root)))
      await git.remote(
        ["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}`],
        root,
        await git.remoteUrl(root, REMOTE),
        {
          check: false,
          timeoutMs: 60_000,
        },
      )
    if (await hasRef(root, `refs/remotes/${REMOTE}/${BRANCH}`)) {
      await git.run(["branch", "--quiet", "--track", BRANCH, `${REMOTE}/${BRANCH}`], root)
      how = `${REMOTE}/${BRANCH}`
    } else await createBranch(root, tryOps(root)?.name ?? basename(root), BRANCH)
  } else how = `the existing ${BRANCH} branch`
  await git.run(["worktree", "prune"], root, { check: false })
  await git.run(["worktree", "add", "--quiet", "records", BRANCH], root)
  ensureIgnored(root)
  return `mounted records/ from ${how}`
}

/**
 * Move records tracked on the default branch (an ops repo from 0.3 or before) to the records branch, keeping
 * their history (git subtree split; a single commit when that is not available), then mount them.
 */
export async function migrate(root: string): Promise<string[]> {
  const cfg = tryOps(root)
  if (!cfg?.isOpsRepo) throw new ShareError("not an ops repo")
  const BRANCH = branchName(cfg)
  if (branchLayout(cfg) && (await mountState(root)) === "mounted")
    return ["records are already on their own branch"]
  const out: string[] = []
  let dirty = (await git.status(root)).map((e) => e.path)
  // Record files left by this or an earlier turn are saved first (the autosave the hooks would run).
  if (dirty.some((p) => p.startsWith("records/"))) {
    out.push(...(await autosave(root)))
    dirty = (await git.status(root)).map((e) => e.path)
  }
  if (dirty.length)
    throw new ShareError(
      `commit or stash these first, so the move is one clean commit: ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? " …" : ""}${out.length ? `\n${out.join("\n")}` : ""}`,
    )
  if (await hasRef(root, `refs/heads/${BRANCH}`))
    throw new ShareError(
      `a ${BRANCH} branch exists already: to use it as the records branch, \`wh record mount\` (records.branch names it)`,
    )
  const tree = await git.run(["rev-parse", "--verify", "--quiet", "HEAD:records"], root, { check: false })
  if (tree.code !== 0) {
    out.push("no records were committed on this branch: starting a new records branch")
    await createBranch(root, cfg.name, BRANCH)
  } else {
    const split = await git.run(["subtree", "split", "--quiet", "--prefix=records", "-b", BRANCH], root, {
      check: false,
      timeoutMs: 600_000,
    })
    if (split.code === 0) out.push("moved records/ with its history (git subtree split)")
    else {
      const env = await identityEnv(root)
      const commit = (
        await git.run(
          ["commit-tree", tree.stdout.trim(), "-m", "records: moved from the default branch"],
          root,
          {
            env,
          },
        )
      ).stdout.trim()
      await git.run(["update-ref", `refs/heads/${BRANCH}`, commit, ""], root)
      out.push("moved records/ as one commit (git subtree is not available, so the history stays on main)")
    }
    await git.run(["rm", "-r", "-q", "--cached", "--", "records"], root)
  }
  rmSync(records.recordsDir(root), { recursive: true, force: true })
  ensureIgnored(root)
  writeOpsYaml(root, { ...cfg.ops, records: "branch" })
  await git.run(["add", "--", ".gitignore", "ops.yaml"], root)
  await git.run(["commit", "-q", "-m", "Move records to their own branch (wh record migrate)"], root, {
    env: await identityEnv(root),
  })
  await git.run(["worktree", "add", "--quiet", "records", BRANCH], root)
  out.push("records/ is now a worktree of the records branch; commit and push the default branch as usual")
  return out
}

// ---- saving (autosave) --------------------------------------------------------------------------------------

/** Files under records/ that are written once and never edited (default: a workstream's baseline.md). */
export function frozenPatterns(cfg: Ops | null): string[] {
  const set = cfg?.list("records.frozen")
  return set?.length ? set : ["workstreams/*/baseline.md"]
}

/** Changed files (repo-relative) that are frozen and already committed: edited or removed, not newly written. */
async function frozenEdits(
  repo: string,
  files: string[],
  prefix: string,
  frozen: string[],
): Promise<string[]> {
  const out: string[] = []
  for (const f of files) {
    const rel = f.slice(prefix.length)
    if (
      !matchAny(
        frozen.map((p) => `/${p}`),
        rel,
      )
    )
      continue
    if ((await git.run(["cat-file", "-e", `HEAD:${f}`], repo, { check: false })).code === 0) out.push(rel)
  }
  return out
}

/** A record main file whose status: or share: has a value nothing understands. */
function frontMatterProblems(repo: string, files: string[], prefix: string): string[] {
  const out: string[] = []
  const mains = new Set(Object.values(records.KINDS).map((k) => k.main))
  for (const f of files) {
    const rel = f.slice(prefix.length)
    const parts = rel.split("/")
    if (parts.length !== 3 || !kindOfFolder(parts[0] ?? "") || !mains.has(parts[2] as never)) continue
    const p = join(repo, f)
    if (!existsSync(p)) continue
    let meta: Record<string, unknown>
    try {
      meta = splitFrontMatter(readFileSync(p, "utf-8")).meta
    } catch {
      out.push(`${rel}: front matter does not parse`)
      continue
    }
    if (meta.status !== undefined && !records.STATUSES.includes(meta.status as records.Status))
      out.push(`${rel}: status must be one of ${records.STATUSES.join(", ")}`)
    if (meta.share !== undefined && typeof meta.share !== "boolean")
      out.push(`${rel}: share must be true or false`)
  }
  return out
}

/**
 * The scan of what changed: for a file git already has, only the lines this change adds (an old line that only
 * looks like a secret does not hold a record back forever); a new file whole.
 */
async function scanChanged(
  repo: string,
  files: string[],
  opts: ReturnType<typeof optionsFor>,
): Promise<FileFinding[]> {
  const out: FileFinding[] = []
  const fresh: string[] = []
  const known: string[] = []
  for (const f of files) {
    const tracked = (await git.run(["cat-file", "-e", `HEAD:${f}`], repo, { check: false })).code === 0
    ;(tracked ? known : fresh).push(f)
  }
  out.push(
    ...scanFiles(
      fresh.map((f) => join(repo, f)),
      repo,
      opts,
    ),
  )
  for (const f of known) {
    const p = join(repo, f)
    if (!existsSync(p)) continue
    if (statSync(p).size > 5 * 1024 * 1024) {
      out.push({ file: f, line: 0, kind: "file over 5 MB" })
      continue
    }
    const diff = await git.run(["diff", "-U0", "--no-color", "--no-ext-diff", "HEAD", "--", f], repo, {
      check: false,
    })
    for (const x of scanAdded(parseAdded(diff.stdout), opts)) out.push(x)
  }
  return out
}

const RECORD_FOLDERS = new Set<string>(Object.values(records.KINDS).map((k) => k.folder))

/** The unit a path under records/ belongs to: a record folder, a file directly under a kind folder (a site file
 * such as investigations/index.html), or its top-level entry. */
export function unitOf(rel: string): string {
  const parts = rel.split("/")
  if (RECORD_FOLDERS.has(parts[0] ?? "") && parts.length > 2) return parts.slice(0, 2).join("/")
  if (RECORD_FOLDERS.has(parts[0] ?? "") && parts.length === 2) return rel
  if (parts[0] === "signals" && parts.length > 2) return parts.slice(0, 2).join("/")
  return parts[0] ?? rel
}

/**
 * Machine state under records/, never a record unit: a top-level dot-folder other than `.github` (a cache a tool
 * wrote, such as `.cache/`) and `node_modules`. A top-level dot-file (`.gitignore`) is a unit like any file.
 */
export function isMachineState(rel: string): boolean {
  const [top = "", ...rest] = rel.split("/")
  if (!rest.length) return false
  return top === "node_modules" || (top.startsWith(".") && top !== ".github")
}

/** The paths among `files` that git ignores, by the ignore rules alone (a tracked file too). */
async function ignoredOf(repo: string, files: string[]): Promise<Set<string>> {
  if (!files.length) return new Set()
  const r = await git.run(["check-ignore", "-z", "--no-index", "--stdin"], repo, {
    check: false,
    input: `${files.join("\0")}\0`,
  })
  return new Set(r.stdout.split("\0").filter(Boolean))
}

/**
 * Stage `files` (paths from git status) and return the ones a commit can name. A file deleted since the status,
 * or whose deletion is already staged, must not fail the add (`pathspec did not match`); one git no longer knows
 * in the index or HEAD is dropped.
 */
async function stage(repo: string, files: string[]): Promise<string[]> {
  const listed = async (args: string[]) =>
    new Set(
      (await git.run([...args, "--", ...files], repo, { check: false })).stdout.split("\0").filter(Boolean),
    )
  const indexed = await listed(["ls-files", "-z", "--cached"])
  const add = files.filter((f) => existsSync(join(repo, f)) || indexed.has(f))
  if (add.length) await git.run(["add", "--", ...add], repo)
  const after = await listed(["ls-files", "-z", "--cached"])
  const head = await listed(["ls-tree", "-r", "-z", "--name-only", "HEAD"])
  return files.filter((f) => after.has(f) || head.has(f))
}

/**
 * Stop tracking machine state that was committed under records/ before it was ignored (a teammate's autosave
 * committed `.cache/` when the records branch did not ignore it yet): files in a top-level dot-folder other than
 * `.github` that git tracks and its ignore rules now match. Removed from the index only, in a commit of its own;
 * the files stay on disk. Waits while anything else is staged, since the commit takes the whole index (a commit
 * naming the paths would take them back from the disk). Returns a note, or null when there was nothing to do.
 */
async function untrackIgnoredState(repo: string, prefix: string): Promise<string | null> {
  const tracked = (
    await git.run(
      ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard", "--", prefix || "."],
      repo,
      {
        check: false,
      },
    )
  ).stdout
    .split("\0")
    .filter(Boolean)
  const dirs = [
    ...new Set(
      tracked
        .filter((f) => f.startsWith(prefix) && isMachineState(f.slice(prefix.length)))
        .map((f) => f.slice(prefix.length).split("/")[0] ?? ""),
    ),
  ]
    .filter((d) => d.startsWith("."))
    .toSorted()
  if (!dirs.length) return null
  if ((await git.run(["diff", "--cached", "--quiet"], repo, { check: false })).code !== 0) return null
  const names = dirs.join(", ")
  await git.run(["rm", "-r", "--cached", "--quiet", "--", ...dirs.map((d) => `${prefix}${d}`)], repo)
  const msg = `records: stop tracking ${names} (ignored machine state; the files stay on disk)`
  const r = await git.run(["commit", "-q", "--no-verify", "-m", msg], repo, {
    check: false,
    env: await identityEnv(repo),
  })
  if (r.code === 0) return `autosave stopped tracking ${names} in records/ (ignored machine state)`
  await git.run(["reset", "-q", "--", ...dirs.map((d) => `${prefix}${d}`)], repo, { check: false })
  return `autosave could not untrack ${names}: ${r.stderr.trim().slice(0, 200)}`
}

function isFileAt(rec: string, unit: string): boolean {
  try {
    return statSync(join(rec, unit)).isFile()
  } catch {
    return false
  }
}

function kindOfFolder(folder: string): records.RecordKind | null {
  for (const [kind, k] of Object.entries(records.KINDS))
    if (k.folder === folder) return kind as records.RecordKind
  return null
}

/** Commit every changed file under records/ after the scan. Returns notes for the user. Never pushes. `report`,
 * when given, gets the names of the records saved. */
export async function autosave(root: string, report?: { saved: string[] }): Promise<string[]> {
  const notes: string[] = []
  const rec = records.recordsDir(root)
  if (!existsSync(rec) || !(await git.isRepo(rec))) return notes
  const repo = await git.toplevel(rec)
  if (!repo) return notes
  if (await git.inProgress(repo)) {
    const healed = await recover(root)
    if (healed) notes.push(healed)
    if (await git.inProgress(repo))
      return [...notes, "autosave skipped: a merge or rebase is in progress in the records repo"]
  }
  const cfg = tryOps(root)
  if (!cfg) return ["autosave skipped: the config does not load (wh doctor)"]
  return withLock(lockFile(root), async () => {
    let prefix = paths.relPosix(rec, repo)
    prefix = prefix === "." ? "" : `${prefix.replace(/\/+$/, "")}/`
    const untracked = await untrackIgnoredState(repo, prefix)
    if (untracked) notes.push(untracked)
    const candidates = (await git.status(repo))
      .map((e) => e.path)
      .filter((n) => n.startsWith(prefix) && !isMachineState(n.slice(prefix.length)))
    const ignored = await ignoredOf(repo, candidates)
    const changed = candidates.filter((n) => !ignored.has(n))
    if (!changed.length) return notes
    const byUnit = new Map<string, string[]>()
    for (const name of changed) {
      const key = unitOf(name.slice(prefix.length))
      byUnit.set(key, [...(byUnit.get(key) ?? []), name])
    }
    const scanOpts = optionsFor(cfg)
    const frozen = frozenPatterns(cfg)
    let commit: string[] = []
    const units: [string, string[]][] = []
    for (const [key, files] of [...byUnit].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      const findings = await scanChanged(repo, files, scanOpts)
      if (findings.length) {
        const where = findings
          .slice(0, 3)
          .map((f) => `${f.file}:${f.line} (${f.kind})`)
          .join(", ")
        notes.push(`autosave held back ${key}: ${where}. Remove it, then the next turn saves the record.`)
        continue
      }
      const thawed = await frozenEdits(repo, files, prefix, frozen)
      if (thawed.length) {
        notes.push(
          `autosave held back ${key}: ${thawed.join(", ")} is frozen (records.frozen) and was edited. Restore it (git -C records checkout -- <file>); log the change in the main file instead.`,
        )
        continue
      }
      const bad = frontMatterProblems(repo, files, prefix)
      if (bad.length) {
        notes.push(`autosave held back ${key}: ${bad.join("; ")}`)
        continue
      }
      commit.push(...files)
      units.push([key, files])
    }
    const named = new Set(commit.length ? await stage(repo, commit) : [])
    const saved = units
      .filter(([, files]) => files.some((f) => named.has(f)))
      .map(([key]) => (kindOfFolder(key.split("/")[0] ?? "") ? (key.split("/").pop() ?? key) : key))
    commit = commit.filter((f) => named.has(f))
    if (commit.length) {
      const msg = `records: ${saved.slice(0, 4).join(", ")}${saved.length > 4 ? ` and ${saved.length - 4} more` : ""}`
      // The scan above is the pre-commit hook's own, so the hook is not run a second time.
      const r = await git.run(["commit", "-q", "--no-verify", "-m", msg, "--", ...commit], repo, {
        check: false,
        env: await identityEnv(repo),
      })
      if (r.code === 0) report?.saved.push(...saved)
      else notes.push(`autosave commit failed: ${r.stderr.trim().slice(0, 200)}`)
    }
    for (const key of byUnit.keys()) {
      const [folder, name] = key.split("/")
      const kind = kindOfFolder(folder ?? "")
      if (!kind || !name) continue
      const d = join(rec, key)
      if (existsSync(join(d, records.KINDS[kind].main)) && !new records.Rec(kind, d, {}).sessions().length)
        notes.push(`${key} has no session file: \`wh record session ${name.slice(11)} --angle <angle>\``)
    }
    return notes
  })
}

// ---- publishing ---------------------------------------------------------------------------------------------

export interface PushState {
  at: string
  published?: string[]
  private?: string[]
  conflict?: string[]
  error?: string
  notes?: string[]
  /** The last push that left nothing shared unpublished (kept across later failures). */
  lastSuccessAt?: string
}

export const pushStateFile = (root: string) => join(paths.cacheDir(root), "records-push.json")

export function readPushState(root: string): PushState | null {
  try {
    return JSON.parse(readFileSync(pushStateFile(root), "utf-8")) as PushState
  } catch {
    return null
  }
}

function writePushState(root: string, state: PushState) {
  const lastSuccessAt = state.lastSuccessAt ?? readPushState(root)?.lastSuccessAt
  try {
    writeFileSync(
      pushStateFile(root),
      `${JSON.stringify(lastSuccessAt ? { ...state, lastSuccessAt } : state, null, 1)}\n`,
    )
  } catch {
    // the result is also returned
  }
}

async function fetchRecords(
  rec: string,
  BRANCH: string,
): Promise<{ ok: boolean; base: string | null; error?: string }> {
  const remoteRef = remoteRefOf(BRANCH)
  const r = await git.remote(
    ["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:${remoteRef}`],
    rec,
    await git.remoteUrl(rec, REMOTE),
    { check: false, timeoutMs: 120_000 },
  )
  if (r.code !== 0) {
    if (git.needsAuth(r.stderr))
      return { ok: false, base: null, error: git.authHint(await git.remoteUrl(rec, REMOTE)) }
    if (/couldn't find remote ref|not found/i.test(r.stderr)) {
      await git.run(["update-ref", "-d", remoteRef], rec, { check: false })
      return { ok: true, base: null }
    }
    return { ok: false, base: null, error: r.stderr.trim().split("\n")[0]?.slice(0, 200) ?? "fetch failed" }
  }
  const base = (
    await git.run(["rev-parse", "--verify", "--quiet", remoteRef], rec, { check: false })
  ).stdout.trim()
  return { ok: true, base: base || null }
}

// ---- recovery -----------------------------------------------------------------------------------------------
//
// A rebase that stops halfway leaves records/ detached, and everything that publishes checks for a mounted
// branch first: nothing publishes until someone clears it. `recover` clears it without losing a file. The branch
// ref does not move until a rebase ends, so every commit is still on it; what a reset could lose is the working
// tree, so that is copied to .cache/records-rescue/<time>/ first and put back afterwards.

/** A rebase or merge younger than this may belong to a run that is still going (a person's, outside the lock). */
export const STALE_MS = 600_000
/** Rescue folders older than this are removed by `wh sync`. */
export const RESCUE_KEEP_DAYS = 14
const MARKERS = ["rebase-merge", "rebase-apply", "MERGE_HEAD"]

export const rescueRoot = (root: string) => join(paths.cacheDir(root), "records-rescue")

/** When the newest rebase or merge marker in records/ was last touched (0: none). */
async function markerTime(rec: string): Promise<number> {
  let newest = 0
  for (const name of MARKERS) {
    const p = await gitPath(rec, name)
    if (p) newest = Math.max(newest, records.mtime(p))
  }
  return newest
}

async function blobAt(rec: string, rev: string, path: string): Promise<string | null> {
  const r = await git.run(["rev-parse", "--verify", "--quiet", `${rev}:${path}`], rec, { check: false })
  return r.code === 0 ? r.stdout.trim() : null
}

/** Write a blob to a file byte for byte (git.run reads text). */
async function blobTo(rec: string, oid: string, file: string): Promise<void> {
  const p = Bun.spawn(["git", "cat-file", "blob", oid], { cwd: rec, stdout: "pipe", stderr: "ignore" })
  await Bun.write(file, await new Response(p.stdout).arrayBuffer())
  if ((await p.exited) !== 0) throw new ShareError(`could not read ${oid}`)
}

interface Rescue {
  dir: string
  files: string[]
  /** Each file's blob at HEAD when it was rescued (what an edit started from); null when HEAD had none. */
  base: Map<string, string | null>
}

/** Copy `files` (paths in records/) to a new rescue folder, checking every copy. Null when none is a file. */
async function rescue(root: string, rec: string, files: string[]): Promise<Rescue | null> {
  const present = [...new Set(files)].filter((f) => isFileAt(rec, f))
  if (!present.length) return null
  const stamp = new Date()
    .toISOString()
    .replaceAll(":", "")
    .replace(/\.\d+Z$/, "Z")
  let dir = join(rescueRoot(root), stamp)
  for (let i = 2; existsSync(dir); i++) dir = join(rescueRoot(root), `${stamp}-${i}`)
  const base = new Map<string, string | null>()
  for (const f of present) {
    const to = join(dir, f)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(join(rec, f), to)
    if (!readFileSync(to).equals(readFileSync(join(rec, f))))
      throw new ShareError(`could not save ${f} to ${paths.short(dir)}: nothing was changed`)
    base.set(f, await blobAt(rec, "HEAD", f))
  }
  return { dir, files: present, base }
}

/**
 * Put rescued files back on the branch now checked out. A file the branch holds identically is skipped; one the
 * branch has not changed since the edit started (or does not have) is written back; one both changed is merged
 * (git merge-file). What does not merge cleanly stays in the rescue folder only, and is returned.
 */
async function restore(rec: string, saved: Rescue): Promise<string[]> {
  const kept: string[] = []
  for (const f of saved.files) {
    const from = join(saved.dir, f)
    const dest = join(rec, f)
    const now = await blobAt(rec, "HEAD", f)
    const mine = (await git.run(["hash-object", "--", from], rec)).stdout.trim()
    if (now === mine) continue
    const before = saved.base.get(f) ?? null
    if (now === null || now === before) {
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(from, dest)
      continue
    }
    if (before !== null) {
      const ours = `${from}.wh-branch`
      const old = `${from}.wh-base`
      try {
        await blobTo(rec, now, ours)
        await blobTo(rec, before, old)
        if ((await git.run(["merge-file", "-q", ours, old, from], rec, { check: false })).code === 0) {
          copyFileSync(ours, dest)
          continue
        }
      } finally {
        rmSync(ours, { force: true })
        rmSync(old, { force: true })
      }
    }
    kept.push(f)
  }
  return kept
}

/** Whether records/ is back on `branch` at `tip` with nothing in progress. */
async function settled(rec: string, branch: string, tip: string): Promise<boolean> {
  if (await git.inProgress(rec)) return false
  const head = (await git.run(["rev-parse", "--abbrev-ref", "HEAD"], rec, { check: false })).stdout.trim()
  const at = (await git.run(["rev-parse", "HEAD"], rec, { check: false })).stdout.trim()
  return head === branch && at === tip
}

/** Test seam: make `rebase --abort` / `merge --abort` fail, to exercise the fallback. */
export const testHooks = { failAbort: false }

/** A status entry the stopped pick left unmerged: it holds conflict markers, not the user's work. */
const unmerged = (xy: string) => xy.includes("U") || xy === "AA" || xy === "DD"

/** `recover` without the lock: the caller holds it. */
async function recoverLocked(root: string, rec: string, force: boolean): Promise<string | null> {
  const doing = await git.inProgress(rec)
  if (doing !== "rebase" && doing !== "merge") return null
  if (!force) {
    const t = await markerTime(rec)
    if (!t || Date.now() - t < STALE_MS) return null
  }
  const branch = branchOf(root)
  const rebasing = doing === "rebase" ? await rebasingBranch(rec) : branch
  if (rebasing !== branch) return null
  const tip = (
    await git.run(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], rec, { check: false })
  ).stdout.trim()
  if (!tip) return null
  // 1. Rescue: every modified, added and untracked file, before anything resets the tree. A file the stopped
  // pick left unmerged holds conflict markers, not the user's work, and stays out.
  const entries = (await git.status(rec)).filter((e) => !isMachineState(e.path))
  const saved = await rescue(
    root,
    rec,
    entries.filter((e) => !unmerged(e.xy)).map((e) => e.path),
  )
  // 2. Untracked files are saved: move them out of the checkout's way (they are what blocks an abort).
  const untracked = entries.filter((e) => e.xy === "??" && isFileAt(rec, e.path)).map((e) => e.path)
  for (const f of untracked) rmSync(join(rec, f), { force: true })
  // 3. Abort; 4. when that fails, remove the markers and check the branch out again. Its ref never moved.
  let autostash = ""
  try {
    autostash = readFileSync(await gitPath(rec, "rebase-merge/autostash"), "utf-8").trim()
  } catch {
    // no autostash
  }
  if (!testHooks.failAbort) await git.run([doing, "--abort"], rec, { check: false })
  let how = `aborted the ${doing}`
  if (!(await settled(rec, branch, tip))) {
    for (const m of [...MARKERS, "MERGE_MSG", "MERGE_MODE", "AUTO_MERGE"]) {
      const p = await gitPath(rec, m)
      if (p) rmSync(p, { recursive: true, force: true })
    }
    await git.run(["switch", "--force", "--quiet", branch], rec, { check: false })
    if (autostash)
      await git.run(
        ["stash", "store", "-m", "wheelhouse: records autostash from a stuck rebase", autostash],
        rec,
        {
          check: false,
        },
      )
    how = `its abort failed, so wheelhouse removed the ${doing} state and checked ${branch} out again`
  }
  const where = saved ? paths.short(saved.dir) : ""
  if (!(await settled(rec, branch, tip))) {
    // Leave the untracked files where they were; the saved copies stay too.
    for (const f of untracked) if (saved && !isFileAt(rec, f)) copyFileSync(join(saved.dir, f), join(rec, f))
    return `could not clear the ${doing} in records/: \`wh doctor\`${saved ? `; your files are saved in ${where}` : ""}`
  }
  // 5. Put the rescued files back.
  const kept = saved ? await restore(rec, saved) : []
  return [
    `cleared a stuck ${doing} in records/ (${how})`,
    saved ? `; your uncommitted files are saved in ${where}` : "",
    kept.length ? `; these differ from the branch and are only there: ${kept.slice(0, 5).join(", ")}` : "",
    autostash && how.startsWith("its abort") ? "; its autostash is in `git -C records stash list`" : "",
  ].join("")
}

/**
 * Clear a rebase or merge that stopped halfway in records/ (older than ten minutes, or any age with `force`),
 * keeping every commit and every file: see the section comment. Returns a note for the user, or null when there
 * was nothing to do (or a live run holds the lock).
 */
export async function recover(root: string, opts: { force?: boolean } = {}): Promise<string | null> {
  if (!branchLayout(tryOps(root))) return null
  const rec = records.recordsDir(root)
  if (!existsSync(rec)) return null
  const top = await git.toplevel(rec)
  // records/ inside the ops repo's own tree: a rebase there is the ops repo's, never ours to clear.
  if (!top || same(top, root) || !(await git.inProgress(rec))) return null
  try {
    return await withLock(
      lockFile(root),
      () => recoverLocked(root, rec, opts.force === true),
      undefined,
      5000,
    )
  } catch (error) {
    if (error instanceof ShareError && /is held by another process/.test(error.message)) return null
    throw error
  }
}

/** Remove rescue folders older than RESCUE_KEEP_DAYS. Returns how many went. */
export function pruneRescues(root: string, now = Date.now()): number {
  const dir = join(paths.cacheDir(root), "records-rescue")
  let n = 0
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const p = join(dir, name)
    if (now - records.mtime(p) < RESCUE_KEEP_DAYS * 86_400_000) continue
    rmSync(p, { recursive: true, force: true })
    n++
  }
  return n
}

/**
 * Untracked files at a path a commit on either side of the rebase adds would stop a pick (and then its abort):
 * the 2026-12 incident. Move them to a rescue folder first; `restore` puts them back after the rebase.
 */
async function clearCollisions(root: string, rec: string, onto: string): Promise<Rescue | null> {
  const added = new Set(
    (
      await git.run(
        ["log", "--format=", "--name-only", "-z", "--no-renames", "--diff-filter=A", `${onto}...HEAD`],
        rec,
        {
          check: false,
        },
      )
    ).stdout
      .split("\0")
      .map((s) => s.trim())
      .filter(Boolean),
  )
  if (!added.size) return null
  const untracked = (
    await git.run(["ls-files", "-z", "--others", "--exclude-standard"], rec, { check: false })
  ).stdout
    .split("\0")
    .filter((f) => f && added.has(f))
  const saved = await rescue(root, rec, untracked)
  for (const f of saved?.files ?? []) rmSync(join(rec, f), { force: true })
  return saved
}

/**
 * Rebase the local branch on `onto`; on a conflict, abort and return the conflicting files. An abort that leaves
 * the rebase behind is cleared at once (`recover`), never left for the next run to trip on.
 */
async function rebaseOnto(
  root: string,
  rec: string,
  onto: string,
  notes: string[],
): Promise<string[] | null> {
  const ancestor = await git.run(["merge-base", "--is-ancestor", onto, "HEAD"], rec, { check: false })
  if (ancestor.code === 0) return null
  const moved = await clearCollisions(root, rec, onto)
  const putBack = async () => {
    const kept = moved ? await restore(rec, moved) : []
    if (kept.length)
      notes.push(
        `untracked ${kept.join(", ")} differed from what the branch now holds: saved in ${paths.short(moved?.dir ?? "")}`,
      )
  }
  const env = await identityEnv(rec)
  const r = await git.run(["rebase", "--quiet", "--autostash", "--empty=drop", onto], rec, {
    check: false,
    timeoutMs: 120_000,
    env,
  })
  if (r.code === 0) {
    await putBack()
    return null
  }
  const conflicted = (await git.run(["diff", "--name-only", "--diff-filter=U"], rec, { check: false })).stdout
    .split("\n")
    .filter(Boolean)
  if (!testHooks.failAbort) await git.run(["rebase", "--abort"], rec, { check: false })
  if (await git.inProgress(rec)) {
    const note = await recoverLocked(root, rec, true)
    if (note) notes.push(note)
  }
  await putBack()
  return conflicted.length
    ? conflicted
    : [`(the rebase failed: run \`git -C records rebase ${onto.slice(0, 10)}\` to see why)`]
}

async function show(rec: string, rev: string, path: string): Promise<string | null> {
  const r = await git.run(["show", `${rev}:${path}`], rec, { check: false })
  return r.code === 0 ? r.stdout : null
}

/** True when `path` is a file (not a folder) at HEAD or in the working tree. */
async function isBlobAt(rec: string, path: string): Promise<boolean> {
  if (isFileAt(rec, path)) return true
  const r = await git.run(["cat-file", "-t", `HEAD:${path}`], rec, { check: false })
  return r.stdout.trim() === "blob"
}

async function isSharedAt(rec: string, rev: string, unit: string): Promise<boolean | null> {
  const [folder] = unit.split("/")
  const kind = kindOfFolder(folder ?? "")
  if (!kind) return null
  const text = await show(rec, rev, `${unit}/${records.KINDS[kind].main}`)
  if (text === null) return null
  try {
    return splitFrontMatter(text).meta.share !== false
  } catch {
    return false
  }
}

export interface Pending {
  /** Units that differ from origin/records and would be published. */
  shared: string[]
  /** Record folders that differ from origin/records but stay on this machine. */
  private: string[]
  /** Published records whose main file now says share: false (they stay published). */
  unshared: string[]
}

/** What differs between `base` (origin/records, or nothing) and HEAD, split by what may leave the machine. */
export async function diffUnits(rec: string, base: string | null): Promise<Pending> {
  const names = base
    ? (await git.run(["diff", "--name-only", "-z", base, "HEAD"], rec)).stdout.split("\0").filter(Boolean)
    : (await git.run(["ls-tree", "-r", "--name-only", "-z", "HEAD"], rec)).stdout.split("\0").filter(Boolean)
  const units = [...new Set(names.map(unitOf))].toSorted()
  const out: Pending = { shared: [], private: [], unshared: [] }
  for (const unit of units) {
    const now = await isSharedAt(rec, "HEAD", unit)
    const before = base ? await isSharedAt(rec, base, unit) : null
    if (now === null && before === null) {
      const parts = unit.split("/")
      // A record folder with no main file on either side (half-written): wait for its main file. A file directly
      // under a kind folder, or a top-level entry, is not a record.
      const recordFolder = parts.length === 2 && kindOfFolder(parts[0] ?? "") && !(await isBlobAt(rec, unit))
      if (recordFolder) out.private.push(unit)
      else out.shared.push(unit)
    } else if (before !== null) {
      out.shared.push(unit)
      if (now === false) out.unshared.push(unit)
    } else if (now) out.shared.push(unit)
    else out.private.push(unit)
  }
  return out
}

export async function pending(root: string): Promise<Pending & { base: string | null }> {
  const rec = records.recordsDir(root)
  const base = (
    await git.run(["rev-parse", "--verify", "--quiet", remoteRefOf(branchOf(root))], rec, { check: false })
  ).stdout.trim()
  return { ...(await diffUnits(rec, base || null)), base: base || null }
}

/** A commit on top of `base` whose tree is base's with `units` replaced by HEAD's version of them. */
async function publishCommit(
  root: string,
  rec: string,
  base: string | null,
  units: string[],
  message: string,
) {
  const index = join(paths.cacheDir(root), `records-publish-${process.pid}.index`)
  const env = { ...(await identityEnv(rec)), GIT_INDEX_FILE: index }
  const run = (args: string[], input?: string) => git.run(args, rec, { env, input })
  try {
    await run(base ? ["read-tree", base] : ["read-tree", "--empty"])
    for (const unit of units) {
      const present = (await run(["ls-files", "-z", "--cached", "--", unit])).stdout
      if (present) await run(["update-index", "-z", "--force-remove", "--stdin"], present)
      const entries = (await run(["ls-tree", "-r", "-z", "--full-tree", "HEAD", "--", unit])).stdout
      if (entries) await run(["update-index", "-z", "--index-info"], entries)
    }
    const tree = (await run(["write-tree"])).stdout.trim()
    if (base && (await run(["rev-parse", `${base}^{tree}`])).stdout.trim() === tree) return null
    return (await run(["commit-tree", tree, "-m", message, ...(base ? ["-p", base] : [])])).stdout.trim()
  } finally {
    rmSync(index, { force: true })
  }
}

/**
 * Rebuild the local branch on what was just published: the published commit itself when nothing else differs,
 * else one local commit on top of it holding HEAD's exact tree (the private records). Replaying the local
 * commits instead would conflict wherever a commit created a file the published commit already has.
 */
async function rebuildOn(rec: string, published: string, privateUnits: string[]) {
  const headTree = (await git.run(["rev-parse", "HEAD^{tree}"], rec)).stdout.trim()
  const pubTree = (await git.run(["rev-parse", `${published}^{tree}`], rec)).stdout.trim()
  let target = published
  if (headTree !== pubTree) {
    const names = privateUnits.map((u) => u.split("/").pop() ?? u)
    const message = `records: kept on this machine${names.length ? ` (${names.slice(0, 4).join(", ")}${names.length > 4 ? ", …" : ""})` : ""}`
    const env = await identityEnv(rec)
    target = (
      await git.run(["commit-tree", headTree, "-p", published, "-m", message], rec, { env })
    ).stdout.trim()
  }
  await git.run(["reset", "-q", "--soft", target], rec)
}

export interface PushResult {
  published: string[]
  private: string[]
  notes: string[]
  conflict?: string[]
  commit?: string
}

/**
 * Publish the shared units that differ from origin/records. `only` limits it to these record slugs or units
 * (naming a private one is refused). Never forces; retries when someone pushed in between.
 */
/** Units that publish only with a push someone asked for (`records.publish_confirm`, patterns like `.github`). */
export function confirmPatterns(cfg: Ops | null): string[] {
  return cfg?.list("records.publish_confirm") ?? []
}

export async function push(
  root: string,
  opts: { only?: string[]; retries?: number; auto?: boolean } = {},
): Promise<PushResult> {
  if (process.env.WHEELHOUSE_NO_PUSH)
    throw new ShareError("WHEELHOUSE_NO_PUSH is set: nothing publishes in a test run")
  const cfg = tryOps(root)
  const BRANCH = branchName(cfg)
  const remoteRef = remoteRefOf(BRANCH)
  if (!branchLayout(cfg))
    throw new ShareError("records are on the default branch: `wh record migrate` moves them first")
  // Before the mount check: a rebase that stopped halfway is what makes records/ look unmounted.
  const healed = await recover(root)
  if ((await mountState(root)) !== "mounted")
    throw new ShareError("records/ is not mounted: `wh doctor --fix`")
  const rec = records.recordsDir(root)
  if (!(await hasRemote(root)))
    return { published: [], private: [], notes: ["no remote: records stay on this machine"] }
  const notes = [...(healed ? [healed] : []), ...(await autosave(root))]
  return withLock(lockFile(root), async () => {
    const recovered = await recoverLocked(root, rec, false)
    if (recovered) notes.push(recovered)
    if (await git.inProgress(rec))
      throw new ShareError("a rebase or merge is in progress in records/: finish or abort it first")
    const tries = Math.max(1, opts.retries ?? 3)
    for (let attempt = 1; attempt <= tries; attempt++) {
      const fetched = await fetchRecords(rec, BRANCH)
      if (!fetched.ok) {
        const result = { published: [], private: [], notes: [...notes, `fetch failed: ${fetched.error}`] }
        writePushState(root, { at: new Date().toISOString(), error: fetched.error, notes: result.notes })
        return result
      }
      const base = fetched.base
      if (base) {
        const conflict = await rebaseOnto(root, rec, base, notes)
        if (conflict) {
          const result = { published: [], private: [], notes, conflict }
          writePushState(root, { at: new Date().toISOString(), conflict })
          return result
        }
      }
      const diff = await diffUnits(rec, base)
      let units = diff.shared
      if (opts.only?.length) {
        const wanted = opts.only.map((o) => o.replace(/\/+$/, ""))
        const pick = (u: string) =>
          wanted.some((w) => u === w || u.endsWith(`/${w}`) || u.slice(u.indexOf("/") + 12) === w)
        const refused = diff.private.filter(pick)
        if (refused.length)
          throw new ShareError(`${refused.join(", ")} is private: \`wh record share <slug>\` first`)
        units = units.filter(pick)
      }
      const confirm = confirmPatterns(cfg)
      if (opts.auto && confirm.length) {
        const waiting = units.filter((u) =>
          matchAny(
            confirm.map((p) => `/${p}`),
            u,
          ),
        )
        if (waiting.length) {
          notes.push(`waiting for \`wh record push\`: ${waiting.join(", ")} (records.publish_confirm)`)
          units = units.filter((u) => !waiting.includes(u))
        }
      }
      // Units held back by the scan or the report build: the push then is not a full success.
      let held = 0
      for (const u of diff.unshared)
        notes.push(
          `${u} says share: false but is already published; it stays shared (remove it from origin by hand)`,
        )
      // Scan what is about to leave, again: autosave scanned it, but a held-back file may sit in an earlier commit.
      // Only what this push adds over origin counts; a line origin already has is published already.
      const scanned: string[] = []
      for (const unit of units) {
        const added = await git.run(
          ["diff", "-U0", "--no-color", "--no-ext-diff", base ?? EMPTY_TREE, "HEAD", "--", unit],
          rec,
          { check: false },
        )
        const findings = scanAdded(parseAdded(added.stdout), optionsFor(cfg ?? null))
        if (findings.length) {
          held++
          notes.push(
            `held back ${unit}: ${findings
              .slice(0, 2)
              .map((f) => `${f.file}:${f.line} (${f.kind})`)
              .join(", ")}`,
          )
        } else scanned.push(unit)
      }
      // A report that does not build would break the site for everyone (its build is the deploy): hold that one
      // back, with why, and publish the rest.
      const reportUnits = scanned.filter((u) => u.startsWith("reports/") && u.split("/").length === 2)
      if (reportUnits.length) {
        const checked = await checkReports(
          root,
          reportUnits.map((u) => join(rec, u)),
        )
        if ("skipped" in checked) notes.push(`reports not checked before publishing: ${checked.skipped}`)
        else
          for (const u of reportUnits) {
            const why = checked.failed.get(join(rec, u))
            if (!why) continue
            notes.push(`held back ${u}: it does not build (${why}); \`wh report check ${u.split("/")[1]}\``)
            scanned.splice(scanned.indexOf(u), 1)
            held++
          }
      }
      const now = new Date().toISOString()
      const success = held ? {} : { lastSuccessAt: now }
      if (!scanned.length) {
        const result = { published: [], private: diff.private, notes }
        writePushState(root, { at: now, published: [], private: diff.private, notes, ...success })
        return result
      }
      const names = scanned.map((u) => u.split("/").pop() ?? u)
      const message = `records: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`
      const commit = await publishCommit(root, rec, base, scanned, message)
      if (!commit) {
        const result = { published: [], private: diff.private, notes }
        writePushState(root, { at: now, published: [], private: diff.private, notes, ...success })
        return result
      }
      const url = await git.remoteUrl(rec, REMOTE)
      const pushed = await git.remote(
        ["push", "--quiet", REMOTE, `${commit}:refs/heads/${BRANCH}`],
        rec,
        url,
        {
          check: false,
          timeoutMs: pushTimeoutMs(cfg),
          // The pre-push hook refuses a plain push of the records branch; this one publishes shared records only.
          env: { [RECORD_PUSH_ENV]: "1" },
        },
      )
      if (pushed.code !== 0) {
        if (/non-fast-forward|fetch first|rejected/i.test(pushed.stderr) && attempt < tries) continue
        const error = git.needsAuth(pushed.stderr)
          ? git.authHint(url)
          : (pushed.stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? "push failed")
        writePushState(root, { at: new Date().toISOString(), error })
        return { published: [], private: diff.private, notes: [...notes, `push failed: ${error}`] }
      }
      await git.run(["update-ref", remoteRef, commit], rec)
      await rebuildOn(rec, commit, diff.private)
      await git.run(["branch", "--quiet", `--set-upstream-to=${REMOTE}/${BRANCH}`, BRANCH], rec, {
        check: false,
      })
      writePushState(root, { at: now, published: scanned, private: diff.private, notes, ...success })
      return { published: scanned, private: diff.private, notes, commit }
    }
    return { published: [], private: [], notes: [...notes, "someone kept pushing in between: try again"] }
  })
}

/** Bring in what others published: fetch and rebase on origin/records. */
export async function pull(
  root: string,
): Promise<{ notes: string[]; conflict?: string[]; changed: boolean }> {
  const cfg = tryOps(root)
  if (!branchLayout(cfg)) return { notes: [], changed: false }
  // Before the mount check: a rebase that stopped halfway is what makes records/ look unmounted.
  const healed = await recover(root)
  const notes = healed ? [healed] : []
  if ((await mountState(root)) !== "mounted") return { notes, changed: false }
  if (!(await hasRemote(root))) return { notes, changed: false }
  const rec = records.recordsDir(root)
  const BRANCH = branchName(cfg)
  return withLock(lockFile(root), async () => {
    const recovered = await recoverLocked(root, rec, false)
    if (recovered) notes.push(recovered)
    if (await git.inProgress(rec))
      return { notes: [...notes, "records/ has a rebase or merge in progress"], changed: false }
    const before = (await git.run(["rev-parse", "HEAD"], rec)).stdout.trim()
    const fetched = await fetchRecords(rec, BRANCH)
    if (!fetched.ok) return { notes: [...notes, `fetch failed: ${fetched.error}`], changed: false }
    if (!fetched.base) return { notes, changed: false }
    const conflict = await rebaseOnto(root, rec, fetched.base, notes)
    if (conflict) {
      writePushState(root, { at: new Date().toISOString(), conflict })
      return {
        notes: [...notes, `pulling records conflicts on ${conflict.join(", ")}`],
        conflict,
        changed: false,
      }
    }
    // A conflict stored by an earlier run is over once a rebase on origin goes through.
    const prev = readPushState(root)
    if (prev?.conflict?.length) writePushState(root, { at: new Date().toISOString() })
    const after = (await git.run(["rev-parse", "HEAD"], rec)).stdout.trim()
    return { notes, changed: before !== after }
  })
}

const SESSION_PATH = /^(?:investigations|workstreams|reports)\/[^/]+\/sessions\/[^/]+\.md$/

/**
 * Whether what waits to publish should go now rather than with the next periodic push: a record origin does not
 * have yet, a new session file, or a main file whose status or share changed. (No origin branch yet: true.)
 */
export async function urgent(root: string): Promise<boolean> {
  const rec = records.recordsDir(root)
  const remoteRef = remoteRefOf(branchOf(root))
  if ((await git.run(["rev-parse", "--verify", "--quiet", remoteRef], rec, { check: false })).code !== 0)
    return true
  const changed = (
    await git.run(["diff", "--name-status", "--no-renames", remoteRef, "HEAD"], rec, { check: false })
  ).stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t") as [string, string])
  for (const [status, path] of changed) {
    if (status === "A" && SESSION_PATH.test(path ?? "")) return true
    const unit = unitOf(path ?? "")
    const parts = unit.split("/")
    const kind = kindOfFolder(parts[0] ?? "")
    if (!kind || parts.length !== 2) continue
    if ((await git.run(["cat-file", "-e", `${remoteRef}:${unit}`], rec, { check: false })).code !== 0)
      return true
    if (path === `${unit}/${records.KINDS[kind].main}`) {
      const meta = async (rev: string) => {
        try {
          return splitFrontMatter((await show(rec, rev, path)) ?? "").meta
        } catch {
          return {}
        }
      }
      const [a, b] = [await meta(remoteRef), await meta("HEAD")]
      if (a.status !== b.status || a.share !== b.share) return true
    }
  }
  return false
}

/** Commits on the local records branch that origin/records does not have (0 without a remote branch). */
export async function ahead(root: string): Promise<number> {
  const rec = records.recordsDir(root)
  const remoteRef = remoteRefOf(branchOf(root))
  const base = await git.run(["rev-parse", "--verify", "--quiet", remoteRef], rec, { check: false })
  const range = base.code === 0 ? `${remoteRef}..HEAD` : "HEAD"
  const r = await git.run(["rev-list", "--count", range], rec, { check: false })
  return Number(r.stdout.trim()) || 0
}

/**
 * Shared records that have waited to publish longer than `records.stale_warn_minutes` (default 60): since when,
 * and why. The clock starts at the later of the last full push (`lastSuccessAt`) and the oldest commit origin
 * lacks that touches a shared unit (author date: a rebase keeps it). Units in `records.publish_confirm` wait for
 * a person on purpose and do not count. Null when nothing is late.
 */
export async function staleness(
  root: string,
  now = Date.now(),
): Promise<{ since: string; reason: string } | null> {
  const cfg = tryOps(root)
  if (!branchLayout(cfg) || !(await hasRemote(root))) return null
  const rec = records.recordsDir(root)
  const top = existsSync(rec) ? await git.toplevel(rec) : null
  if (!top || same(top, root)) return null
  const limit = Math.max(1, cfg?.num("records.stale_warn_minutes", 60) ?? 60) * 60_000
  const BRANCH = branchName(cfg)
  const remoteRef = remoteRefOf(BRANCH)
  const state = readPushState(root)
  const mounted = await mountState(root)
  const doing = await git.inProgress(rec)
  const confirm = confirmPatterns(cfg).map((p) => `/${p}`)
  // Which units count: when the branch is checked out and quiet, the shared ones; otherwise every unit.
  const shared =
    mounted === "mounted" && !doing
      ? new Set((await pending(root)).shared.filter((u) => !confirm.length || !matchAny(confirm, u)))
      : null
  const hasBase =
    (await git.run(["rev-parse", "--verify", "--quiet", remoteRef], rec, { check: false })).code === 0
  const range = hasBase ? `${remoteRef}..refs/heads/${BRANCH}` : `refs/heads/${BRANCH}`
  const log = (
    await git.run(["log", "--reverse", "--no-renames", "--format=%x01%aI", "--name-only", range], rec, {
      check: false,
    })
  ).stdout
  let when = 0
  let waiting = 0
  for (const line of log.split("\n")) {
    if (line.startsWith("\u0001")) when = Date.parse(line.slice(1)) || 0
    else if (line && (shared ? shared.has(unitOf(line)) : true)) {
      waiting = when
      break
    }
  }
  if (!waiting) return null
  const since = Math.max(waiting, Date.parse(state?.lastSuccessAt ?? "") || 0)
  if (now - since < limit) return null
  const reason = doing
    ? `a ${doing} is stuck in records/ (\`wh doctor --fix\` clears it)`
    : mounted !== "mounted"
      ? `records/ is ${mounted === "wrong-branch" ? `not on the ${BRANCH} branch` : "not mounted"} (\`wh doctor\`)`
      : state?.conflict?.length
        ? `a conflict in ${state.conflict.slice(0, 3).join(", ")}`
        : state?.error ||
          ((state?.notes ?? []).find((n) => n.startsWith("held back")) ??
            "no push has run since (records.autopush, or no turn has ended)")
  return { since: new Date(since).toISOString(), reason }
}

/** Mark a record shared (one-way). Returns false when it already was. */
export function share(record: records.Rec): boolean {
  if (record.meta.share === true) return false
  writeFileSync(record.main, setFrontMatterKey(readFileSync(record.main, "utf-8"), "share", true))
  return true
}

/** Append one line to the hook log; used by background runs that have nobody to tell. */
export function logLine(root: string, line: string) {
  try {
    appendFileSync(join(paths.cacheDir(root), "hook.log"), `${new Date().toISOString()} ${line}\n`)
  } catch {
    // nothing to do
  }
}
