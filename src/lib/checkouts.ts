// Every checkout this ops repo knows about, with its git state: the ops repo itself, records/ when it is a
// separate checkout, each path repo and every git worktree of it, and each url repo's worktrees under wt/ (its
// standing worktree stands in for the repo). Read only; one git call per checkout.

import { existsSync } from "node:fs"
import { join } from "node:path"
import { tryOps } from "./config.ts"
import type { Ops } from "./config.ts"
import * as git from "./git.ts"
import { canonical } from "./paths.ts"
import * as worktrees from "./worktrees.ts"

export interface Checkout {
  id: string
  label: string
  repo: string
  kind: "ops" | "records" | "repo" | "worktree"
  path: string
  exists: boolean
  isGit: boolean
  branch: string | null
  oid: string | null
  upstream: string | null
  ahead: number
  behind: number
  changes: number
  untracked: number
  conflicts: number
  state: string | null
  lastCommit: number | null
  about: string
  protect: string[]
  /** A worktree of a url: repo that wheelhouse made, so `wh wt rm` can remove it safely. */
  managed?: boolean
  /** Records using it (url: worktrees). */
  records?: string[]
  /** A url: repo with no standing worktree here (never cloned, or `standing: false`): its path is a placeholder. */
  notCloned?: boolean
}

function blank(partial: Pick<Checkout, "id" | "label" | "repo" | "kind" | "path">): Checkout {
  return {
    ...partial,
    exists: existsSync(partial.path),
    isGit: false,
    branch: null,
    oid: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: 0,
    untracked: 0,
    conflicts: 0,
    state: null,
    lastCommit: null,
    about: "",
    protect: [],
  }
}

/** Fill in git state from `git status --porcelain=v2 --branch`. */
export async function inspect(c: Checkout): Promise<Checkout> {
  if (!c.exists || !(await git.isRepo(c.path))) return c
  c.isGit = true
  try {
    // --no-optional-locks: this runs in the background, so it must not take index.lock from under the user's own
    // git commands (it then skips writing the refreshed index, which only costs the next status a little).
    const r = await git.run(
      ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal"],
      c.path,
      {
        timeoutMs: 20_000,
      },
    )
    for (const item of r.stdout.split("\0")) {
      if (item.startsWith("# branch.head ")) {
        const head = item.slice(14)
        c.branch = head === "(detached)" ? null : head
      } else if (item.startsWith("# branch.oid "))
        c.oid = item.slice(13) === "(initial)" ? null : item.slice(13)
      else if (item.startsWith("# branch.upstream ")) c.upstream = item.slice(18)
      else if (item.startsWith("# branch.ab ")) {
        const m = /\+(\d+) -(\d+)/.exec(item)
        c.ahead = Number(m?.[1] ?? 0)
        c.behind = Number(m?.[2] ?? 0)
      } else if (item.startsWith("1 ") || item.startsWith("2 ")) c.changes++
      else if (item.startsWith("u ")) {
        c.changes++
        c.conflicts++
      } else if (item.startsWith("? ")) {
        c.changes++
        c.untracked++
      }
    }
    c.state = await git.inProgress(c.path)
    const log = await git.run(["log", "-1", "--format=%ct"], c.path, { check: false })
    const ts = Number(log.stdout.trim())
    c.lastCommit = Number.isFinite(ts) && ts > 0 ? ts : null
  } catch {
    // a broken repo still shows up, without state
  }
  return c
}

async function gitWorktrees(path: string): Promise<string[]> {
  const r = await git.run(["worktree", "list", "--porcelain"], path, { check: false })
  if (r.code !== 0) return []
  const out: string[] = []
  let current: string | null = null
  let bare = false
  for (const line of `${r.stdout}\n`.split("\n")) {
    if (line.startsWith("worktree ")) current = line.slice(9)
    else if (line === "bare") bare = true
    else if (line === "" && current) {
      if (!bare) out.push(current)
      current = null
      bare = false
    }
  }
  return out
}

const same = (a: string, b: string) =>
  process.platform === "win32"
    ? canonical(a).toLowerCase() === canonical(b).toLowerCase()
    : canonical(a) === canonical(b)

export async function list(root: string, cfg: Ops | null = tryOps(root)): Promise<Checkout[]> {
  const found: Checkout[] = [
    blank({ id: "ops", label: cfg?.name ?? "ops", repo: "ops", kind: "ops", path: root }),
  ]
  const rec = join(root, "records")
  if (existsSync(rec)) {
    const top = await git.toplevel(rec)
    if (top && !same(top, root))
      found.push(blank({ id: "records", label: "records", repo: "ops", kind: "records", path: rec }))
  }
  // Light: each checkout gets its own `git status` below; the list's checks would only repeat it.
  const managed =
    cfg && cfg.repos.some((r) => r.kind === "url")
      ? await worktrees.list(root, cfg, { light: true }).catch(() => [])
      : []
  for (const r of cfg?.repos ?? []) {
    if (r.kind === "url") {
      const mine = managed.filter((w) => w.repo === r.name)
      const stand = mine.find((w) => w.standing)
      const main = blank({
        id: r.name,
        label: r.name,
        repo: r.name,
        kind: "repo",
        path: stand?.path ?? worktrees.wtPath(root, r.name, "(not mirrored yet)"),
      })
      main.about = r.about
      main.protect = r.protect
      main.managed = Boolean(stand)
      if (!stand) main.notCloned = true
      found.push(main)
      for (const w of mine.filter((x) => x !== stand)) {
        const c = blank({
          id: w.id,
          label: `${r.name} ▸ ${w.slug}`,
          repo: r.name,
          kind: "worktree",
          path: w.path,
        })
        c.about = r.about
        c.protect = r.protect
        c.managed = true
        c.records = w.records
        found.push(c)
      }
      continue
    }
    if (!r.path) continue
    const main = blank({ id: r.name, label: r.name, repo: r.name, kind: "repo", path: r.path })
    main.about = r.about
    main.protect = r.protect
    found.push(main)
    if (!main.exists) continue
    for (const wt of await gitWorktrees(r.path)) {
      if (same(wt, r.path)) continue
      const name = wt.split(/[\\/]/).pop() ?? wt
      found.push(
        blank({
          id: `${r.name}/${name}`,
          label: `${r.name} ▸ ${name}`,
          repo: r.name,
          kind: "worktree",
          path: wt,
        }),
      )
    }
  }
  return worktrees.mapLimit(found, INSPECT_CONCURRENCY, inspect)
}

/**
 * How many `git status` run at once. In a large repo each is mostly stat calls, so running every checkout at once
 * hardly shortens the wall time (I/O and endpoint scanners are the limit) but pegs every core while it lasts.
 */
const INSPECT_CONCURRENCY = 4

export function age(epochSeconds: number | null, now = Date.now()): string {
  if (!epochSeconds) return ""
  const s = Math.max(0, Math.round(now / 1000 - epochSeconds))
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86_400) return `${Math.round(s / 3600)}h`
  if (s < 86_400 * 60) return `${Math.round(s / 86_400)}d`
  return `${Math.round(s / (86_400 * 30))}mo`
}
