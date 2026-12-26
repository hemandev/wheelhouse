// Thin wrappers over the git CLI. Arguments are always a list: no shell, so quoting is the same everywhere.

import { existsSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { which } from "./paths.ts"

export class GitError extends Error {
  override name = "GitError"
}

export interface Result {
  code: number
  stdout: string
  stderr: string
}

export function available(): boolean {
  return which("git") !== null
}

async function spawn(
  args: string[],
  cwd: string,
  timeoutMs: number,
  input?: string,
  env?: Record<string, string>,
) {
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(["git", ...args], {
      cwd,
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" },
      windowsHide: true,
    })
  } catch (error) {
    throw new GitError(`git could not start: ${(error as Error).message}`)
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill()
  }, timeoutMs)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).arrayBuffer(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  if (timedOut) throw new GitError(`git ${args.slice(0, 2).join(" ")} timed out after ${timeoutMs / 1000}s`)
  return { code, stdout: new Uint8Array(stdout), stderr }
}

export async function run(
  args: string[],
  cwd: string,
  opts: { check?: boolean; timeoutMs?: number; input?: string; env?: Record<string, string> } = {},
): Promise<Result> {
  if (!available()) throw new GitError("git is not installed or not on PATH")
  const r = await spawn(args, cwd, opts.timeoutMs ?? 60_000, opts.input, opts.env)
  const result = { code: r.code, stdout: new TextDecoder().decode(r.stdout), stderr: r.stderr }
  if ((opts.check ?? true) && r.code !== 0)
    throw new GitError(`git ${args.slice(0, 3).join(" ")} failed: ${r.stderr.trim().slice(0, 300)}`)
  return result
}

const NEEDS_AUTH =
  /could not read (?:username|password)|terminal prompts disabled|authentication failed|invalid username or password|permission denied \(publickey/i

/** True when git failed because the remote wanted credentials it could not ask for (prompts are off). */
export function needsAuth(stderr: string): boolean {
  return NEEDS_AUTH.test(stderr)
}

/** `-c` options that let git borrow the GitHub CLI's login, for an https GitHub URL when `gh` is installed. */
export function ghCredentialArgs(url: string): string[] | null {
  const m = /^https:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url.trim())
  const host = m?.[1]?.toLowerCase()
  const ghHost = (process.env.GH_HOST ?? "").toLowerCase()
  if (!host || !(host === "github.com" || (ghHost && host === ghHost))) return null
  if (!which("gh")) return null
  return ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"]
}

/** What to do when a remote needs a login, without the URL's credentials if it carries any. */
export function authHint(url: string): string {
  const shown = url.replace(/\/\/[^@/]+@/, "//")
  return (
    `${shown} needs a login, and git cannot ask for one here (no terminal). ` +
    "For GitHub: gh auth login, then gh auth setup-git. Elsewhere: set up a git credential helper, or use an SSH URL. " +
    "Then run this again."
  )
}

/**
 * A git command that talks to the remote at `url` (clone, fetch, ls-remote). When it fails for want of a login
 * and the URL is on GitHub, it tries once more with the GitHub CLI's credentials; a login failure then becomes
 * a message that says how to log in.
 */
export async function remote(
  args: string[],
  cwd: string,
  url: string,
  opts: { check?: boolean; timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<Result> {
  let r = await run(args, cwd, { timeoutMs: opts.timeoutMs, env: opts.env, check: false })
  if (r.code !== 0 && needsAuth(r.stderr)) {
    const helper = ghCredentialArgs(url)
    if (helper)
      r = await run([...helper, ...args], cwd, { timeoutMs: opts.timeoutMs, env: opts.env, check: false })
  }
  if ((opts.check ?? true) && r.code !== 0) {
    if (needsAuth(r.stderr)) throw new GitError(authHint(url))
    throw new GitError(`git ${args.slice(0, 3).join(" ")} failed: ${r.stderr.trim().slice(0, 300)}`)
  }
  return r
}

/** The URL of a remote in a repository (for `remote`), or "" when it has none. */
export async function remoteUrl(cwd: string, name = "origin"): Promise<string> {
  const r = await run(["remote", "get-url", name], cwd, { check: false })
  return r.code === 0 ? r.stdout.trim() : ""
}

/** stdout as bytes, for file content. */
export function runBytes(args: string[], cwd: string, timeoutMs = 60_000) {
  if (!available()) throw new GitError("git is not installed or not on PATH")
  return spawn(args, cwd, timeoutMs)
}

export async function isRepo(path: string): Promise<boolean> {
  if (!existsSync(path) || !statSync(path).isDirectory()) return false
  const r = await run(["rev-parse", "--is-inside-work-tree"], path, { check: false })
  return r.code === 0 && r.stdout.trim() === "true"
}

export async function toplevel(path: string): Promise<string | null> {
  const r = await run(["rev-parse", "--show-toplevel"], path, { check: false })
  return r.code === 0 ? r.stdout.trim() : null
}

export interface StatusEntry {
  xy: string
  path: string
}

/** `git status --porcelain`: untracked files included, ignored ones not. */
export async function status(path: string, untracked: "all" | "normal" = "all"): Promise<StatusEntry[]> {
  const r = await run(["status", "--porcelain=v1", "-z", `--untracked-files=${untracked}`], path)
  const parts = r.stdout.split("\0")
  const out: StatusEntry[] = []
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i] ?? ""
    if (item.length < 4) continue
    const xy = item.slice(0, 2)
    out.push({ xy, path: item.slice(3) })
    // A rename or copy is followed by its source path.
    if (xy[0] === "R" || xy[0] === "C") i++
  }
  return out
}

/** The git dir of a worktree, absolute. */
export async function gitDir(path: string): Promise<string | null> {
  const r = await run(["rev-parse", "--git-dir"], path, { check: false })
  if (r.code !== 0) return null
  const d = r.stdout.trim()
  return isAbsolute(d) ? d : join(path, d)
}

/** The operation in progress (merge, rebase, cherry-pick, revert), or null: never commit then. */
export async function inProgress(path: string): Promise<string | null> {
  const gd = await gitDir(path)
  if (!gd) return null
  const marks: [string, string][] = [
    ["rebase-merge", "rebase"],
    ["rebase-apply", "rebase"],
    ["MERGE_HEAD", "merge"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ]
  for (const [file, name] of marks) if (existsSync(join(gd, file))) return name
  return null
}

export async function userName(path: string): Promise<string> {
  const r = await run(["config", "user.name"], path, { check: false })
  return r.stdout.trim() || "unknown"
}
