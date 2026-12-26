// The ops repo keeps its own code up to date (`ops.follow`). At session start the hook runs `wh ops pull` in the
// background: a checkout on the followed branch, with no changes to tracked files and no merge or rebase in
// progress, fetches that branch from origin and fast-forwards to it. It never switches branches, stashes, merges
// a diverged branch or touches untracked files; what it could not do becomes a note for the next prompt, once.

import { readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Ops } from "./config.ts"
import * as git from "./git.ts"
import * as paths from "./paths.ts"

export type Outcome =
  "up-to-date" | "pulled" | "diverged" | "local-changes" | "other-branch" | "no-remote" | "failed"

export interface PullResult {
  outcome: Outcome
  /** The branch this checkout follows (`ops.follow`, else origin's default branch, else main). */
  follow: string
  /** The branch checked out, or "" when HEAD is detached. */
  branch: string
  /** HEAD after the pull. */
  head: string
  /** origin/<follow>, when it was fetched. */
  remote: string
  behind: number
  ahead: number
  /** One line for a person. */
  message: string
}

/** How often the session-start hook may start a pull. */
/**
 * How close together two session starts may start a pull: only a guard against sessions and subagents starting at
 * once. A pull is one background fetch of one branch, so every session start runs one; a longer wait meant a merge
 * made just after another session's pull never reached the next session.
 */
export const THROTTLE_MS = 30_000
const DAY = 86_400_000

const stampFile = (root: string) => join(paths.cacheDir(root), "ops-pull.stamp")
const toldFile = (root: string) => join(paths.cacheDir(root), "ops-pull.json")

const rev = async (root: string, ref: string) => {
  const r = await git.run(["rev-parse", "--verify", "--quiet", ref], root, { check: false })
  return r.code === 0 ? r.stdout.trim() : ""
}

/** The branch checked out, or "" when HEAD is detached. */
export async function currentBranch(root: string): Promise<string> {
  const r = await git.run(["symbolic-ref", "--short", "-q", "HEAD"], root, { check: false })
  return r.code === 0 ? r.stdout.trim() : ""
}

/** The branch this checkout follows: `ops.follow`, else origin's default branch (origin/HEAD), else main. */
export async function followBranch(root: string, cfg: Ops | null): Promise<string> {
  const set = cfg?.get("ops.follow")
  if (typeof set === "string" && set.trim()) return set.trim()
  const head = await git.run(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], root, {
    check: false,
  })
  const name = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : ""
  return name || "main"
}

/** Fetch origin's <follow> into origin/<follow>; the error, or "" when it worked. */
export async function fetchFollow(root: string, follow: string): Promise<string> {
  const ok = await git.run(["check-ref-format", "--branch", follow], root, { check: false })
  if (ok.code !== 0 || follow.startsWith("-")) return `ops.follow is not a branch name: ${follow}`
  const url = await git.remoteUrl(root)
  if (!url) return "no origin remote"
  try {
    await git.remote(
      ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${follow}:refs/remotes/origin/${follow}`],
      root,
      url,
      { timeoutMs: 60_000 },
    )
    return ""
  } catch (error) {
    return (error as Error).message
  }
}

/** Commits on HEAD and not on origin/<follow> (ahead), and the other way round (behind). */
export async function counts(root: string, follow: string): Promise<{ ahead: number; behind: number }> {
  const r = await git.run(
    ["rev-list", "--left-right", "--count", `HEAD...refs/remotes/origin/${follow}`],
    root,
    {
      check: false,
    },
  )
  const [ahead, behind] = r.stdout.trim().split(/\s+/).map(Number)
  return { ahead: ahead || 0, behind: behind || 0 }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** Bring the ops repo up to date with origin/<follow>, when that is a fast-forward of a clean checkout. */
export async function pull(root: string, cfg: Ops | null): Promise<PullResult> {
  const out: PullResult = {
    outcome: "failed",
    follow: "",
    branch: "",
    head: "",
    remote: "",
    behind: 0,
    ahead: 0,
    message: "",
  }
  const done = (outcome: Outcome, message: string) => Object.assign(out, { outcome, message })
  if (!cfg?.isOpsRepo) return done("failed", "not an ops repo (no ops.yaml): nothing to follow")
  if (!(await git.isRepo(root))) return done("failed", "the ops repo is not a git repository")
  out.follow = await followBranch(root, cfg)
  out.branch = await currentBranch(root)
  out.head = await rev(root, "HEAD")
  if (!(await git.remoteUrl(root)))
    return done("no-remote", "the ops repo has no origin remote: nothing to pull")
  if (out.branch !== out.follow)
    return done(
      "other-branch",
      `the ops repo is on ${out.branch || "a detached HEAD"}, ops.follow is ${out.follow}: not pulling. ` +
        `To follow ${out.branch || "another branch"} instead, set \`ops.follow\` in config.local.yaml.`,
    )
  const busy = await git.inProgress(root)
  if (busy)
    return done(
      "local-changes",
      `a ${busy} is in progress in the ops repo: not pulling origin/${out.follow}. Finish or abort it, then \`wh ops pull\`.`,
    )
  const changed = (await git.status(root, "normal")).filter((e) => e.xy !== "??").map((e) => e.path)
  if (changed.length)
    return done(
      "local-changes",
      `the ops repo has uncommitted changes to tracked files (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ", …" : ""}): ` +
        `not pulling origin/${out.follow}. Commit them (on a branch, for a pull request) or put them aside, then \`wh ops pull\`.`,
    )
  const error = await fetchFollow(root, out.follow)
  if (error) return done("failed", `could not fetch origin/${out.follow}: ${error}`)
  out.remote = await rev(root, `refs/remotes/origin/${out.follow}`)
  Object.assign(out, await counts(root, out.follow))
  if (out.behind === 0)
    return done(
      "up-to-date",
      `the ops repo is up to date with origin/${out.follow}${out.ahead ? ` (${plural(out.ahead, "local commit")} not there)` : ""}`,
    )
  if (out.ahead > 0)
    return done(
      "diverged",
      `the ops repo's ${out.branch} and origin/${out.follow} have diverged (${plural(out.ahead, "local commit")}, ${out.behind} new there): not pulling. ` +
        `Show the user \`git log origin/${out.follow}..HEAD\` and let them choose: keep the local commits with \`git rebase origin/${out.follow}\` ` +
        `(then send them as a pull request), or, if they already landed another way, \`git reset --keep origin/${out.follow}\`.`,
    )
  const merged = await git.run(["merge", "--ff-only", "--quiet", `refs/remotes/origin/${out.follow}`], root, {
    check: false,
  })
  if (merged.code !== 0)
    return done(
      "failed",
      `could not fast-forward the ops repo to origin/${out.follow}: ${merged.stderr.trim().split("\n").slice(0, 3).join(" ")}`,
    )
  out.head = await rev(root, "HEAD")
  return done(
    "pulled",
    `the ops repo moved to ${out.head.slice(0, 8)} (${plural(out.behind, "commit")}); skills and hooks on disk changed: restart the agent when convenient`,
  )
}

/** The key an outcome is told under: each pull and each divergence once; the steady states once a day. */
function noteKey(r: PullResult, now: Date): string | null {
  const day = now.toISOString().slice(0, 10)
  const keys: Partial<Record<Outcome, string>> = {
    pulled: `pulled:${r.head}`,
    diverged: `diverged:${r.head}:${r.remote}`,
    "local-changes": `local-changes:${day}`,
    "other-branch": `other-branch:${r.branch}:${r.follow}:${day}`,
    failed: `failed:${day}`,
  }
  return keys[r.outcome] ?? null
}

/** The note to leave for the next prompt about this outcome, or null when it was told already (or says nothing). */
export function noteFor(root: string, r: PullResult, now = new Date()): string | null {
  const key = noteKey(r, now)
  if (!key) return null
  let told: Record<string, string> = {}
  try {
    told = JSON.parse(readFileSync(toldFile(root), "utf-8")) ?? {}
  } catch {
    told = {}
  }
  if (told[key]) return null
  const keep = Object.entries(told).filter(([, at]) => now.getTime() - Date.parse(at) < 30 * DAY)
  told = Object.fromEntries([...keep, [key, now.toISOString()]])
  try {
    writeFileSync(toldFile(root), JSON.stringify(told, null, 1))
  } catch {
    // told again next time
  }
  return r.message
}

/** True, and the stamp renewed, when the last session-start pull is older than THROTTLE_MS. */
export function due(root: string, now = Date.now()): boolean {
  const stamp = stampFile(root)
  try {
    if (now - statSync(stamp).mtimeMs < THROTTLE_MS) return false
  } catch {
    // never pulled
  }
  try {
    writeFileSync(stamp, new Date(now).toISOString())
  } catch {
    return false
  }
  return true
}
