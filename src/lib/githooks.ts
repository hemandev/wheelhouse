// Git hooks: the scan for every commit and push in the ops repo and records/, in any harness or terminal.
//
//   .githooks/pre-commit   the lines a commit adds: credentials and never-mention terms (and, in records/, email
//                          addresses outside privacy.internal_domains, as autosave checks them)
//   .githooks/pre-push     the lines a push adds, the same way; the records branch is pushed only by
//                          `wh record push` (which leaves private records out), and is never deleted
//
// core.hooksPath points at <ops>/.githooks as an absolute path, so the records worktree uses the same hooks. In a
// linked worktree of the ops repo (its config shared with the mirror and every other worktree) it is the relative
// `.githooks`, which git resolves in each worktree to that worktree's own.
// `wh doctor --fix` and the session-start hook set it (never over a hooks path the user set to something else).
// A hook script runs `wh git-hook <name>`; the repo's own .git/hooks/<name>, if any, runs after it.

import { chmodSync, existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { tryOps } from "./config.ts"
import * as git from "./git.ts"
import * as paths from "./paths.ts"
import { branchName } from "./records.ts"
import { optionsFor, scanText } from "./scan.ts"
import type { ScanOptions } from "./scan.ts"

export const HOOK_NAMES = ["pre-commit", "pre-push"] as const
export const RECORD_PUSH_ENV = "WHEELHOUSE_RECORD_PUSH"
const ZERO = /^0+$/

export const hooksDir = (root: string) => join(root, ".githooks")

export interface AddedLine {
  file: string
  line: number
  text: string
}

/** Parse a `git diff -U0` into the lines it adds, with file and line number. */
export function parseAdded(diff: string): AddedLine[] {
  const out: AddedLine[] = []
  let file = ""
  let n = 0
  let header = false
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      header = true
      file = ""
      continue
    }
    if (header && line.startsWith("+++ ")) {
      file = line.slice(4).replace(/^b\//, "")
      continue
    }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(line)
    if (hunk) {
      header = false
      n = Number(hunk[1])
      continue
    }
    if (header) continue
    if (line.startsWith("+")) {
      if (file && file !== "/dev/null") out.push({ file, line: n, text: line.slice(1) })
      n++
    }
  }
  return out
}

export interface HookFinding {
  file: string
  line: number
  kind: string
}

/** Findings in added lines, per file, without the values. */
export function scanAdded(lines: readonly AddedLine[], opts: ScanOptions): HookFinding[] {
  const byFile = new Map<string, AddedLine[]>()
  for (const l of lines) byFile.set(l.file, [...(byFile.get(l.file) ?? []), l])
  const out: HookFinding[] = []
  for (const [file, ls] of byFile)
    for (const f of scanText(ls.map((l) => l.text).join("\n"), opts))
      out.push({ file, line: ls[f.line - 1]?.line ?? 0, kind: f.kind })
  return out
}

async function diffAdded(repo: string, args: string[]): Promise<AddedLine[]> {
  const r = await git.run(["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", ...args], repo, {
    check: false,
    timeoutMs: 120_000,
  })
  return parseAdded(r.stdout)
}

/** Whether `repo` is the records worktree of the ops repo at `root`. */
function isRecords(root: string, repo: string): boolean {
  return paths.samePath(repo, join(root, "records"))
}

function report(what: string, findings: HookFinding[]): string {
  return `${what}:\n${findings
    .slice(0, 20)
    .map((f) => `  ${f.file}:${f.line} (${f.kind})`)
    .join(
      "\n",
    )}\nRemove them (rotate a real credential), or mark a known false positive with wheelhouse:allow on that line.`
}

/** pre-commit: scan what the staged changes add. Returns the message to print, or null when the commit may go on. */
export async function preCommit(root: string, repo: string): Promise<string | null> {
  const cfg = tryOps(root)
  const opts = optionsFor(cfg, { emails: isRecords(root, repo) })
  const findings = scanAdded(await diffAdded(repo, ["--cached"]), opts)
  return findings.length ? report("wheelhouse pre-commit: this commit adds", findings) : null
}

/** The lines `local` adds over what the remote has: from `remote` when we have it, else from the commits no remote
 * branch holds. */
export async function pushedLines(repo: string, local: string, remote: string): Promise<AddedLine[]> {
  if (
    !ZERO.test(remote) &&
    (await git.run(["cat-file", "-e", `${remote}^{commit}`], repo, { check: false })).code === 0
  )
    return diffAdded(repo, [remote, local])
  const fresh = (
    await git.run(["rev-list", "--reverse", local, "--not", "--remotes"], repo, {
      check: false,
      timeoutMs: 60_000,
    })
  ).stdout
    .split("\n")
    .filter(Boolean)
  if (!fresh.length) return []
  const parent = await git.run(["rev-parse", "--verify", "--quiet", `${fresh[0]}^`], repo, { check: false })
  const base =
    parent.code === 0
      ? parent.stdout.trim()
      : (await git.run(["hash-object", "-t", "tree", "--stdin"], repo, { input: "" })).stdout.trim()
  return diffAdded(repo, [base, local])
}

/** pre-push: stdin is git's `<local ref> <local sha> <remote ref> <remote sha>` lines. */
export async function prePush(root: string, repo: string, stdin: string): Promise<string | null> {
  const cfg = tryOps(root)
  const RECORDS_REF = `refs/heads/${branchName(cfg)}`
  const problems: string[] = []
  for (const line of stdin.split("\n")) {
    const [, local, remoteRef, remote] = line.trim().split(/\s+/)
    if (!local || !remoteRef || !remote) continue
    if (remoteRef === RECORDS_REF) {
      if (ZERO.test(local)) {
        problems.push("wheelhouse pre-push: the records branch is never deleted from here.")
        continue
      }
      if (process.env[RECORD_PUSH_ENV] !== "1") {
        problems.push(
          "wheelhouse pre-push: a plain push of the records branch would publish private records too. Use `wh record push`, which publishes only shared ones.",
        )
        continue
      }
    }
    if (ZERO.test(local)) continue
    const opts = optionsFor(cfg, { emails: remoteRef === RECORDS_REF })
    const findings = scanAdded(await pushedLines(repo, local, remote), opts)
    if (findings.length) problems.push(report(`wheelhouse pre-push: ${remoteRef} adds`, findings))
  }
  return problems.length ? problems.join("\n") : null
}

/** Findings in what pushing `branch` from `repo` would add (for `wh wt push`, whose repos have their own hooks). */
export async function scanBranchPush(root: string, repo: string, branch: string): Promise<HookFinding[]> {
  const local = (await git.run(["rev-parse", "HEAD"], repo)).stdout.trim()
  const remote = await git.run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], repo, {
    check: false,
  })
  const lines = await pushedLines(repo, local, remote.code === 0 ? remote.stdout.trim() : "0")
  return scanAdded(lines, optionsFor(tryOps(root), { emails: false }))
}

export interface HooksState {
  /** ok: core.hooksPath is this ops repo's .githooks; unset; moved (an old .githooks path that no longer exists,
   * or another worktree's); other (the user's own hooks path); missing (the ops repo has no .githooks). */
  state: "ok" | "unset" | "moved" | "other" | "missing"
  current: string
  expected: string
}

/**
 * The other worktrees of the repo when `root` is a linked worktree (an ops repo worked on through `wh wt new`),
 * else null. A linked worktree shares its config with them: an absolute hooks path one of them writes is every
 * other one's, and dangles once that worktree is removed.
 */
async function siblings(root: string): Promise<string[] | null> {
  const r = await git.run(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], root, {
    check: false,
  })
  const [dir, common] = r.stdout.trim().split("\n")
  if (r.code !== 0 || !dir || !common || paths.samePath(dir, common)) return null
  const list = await git.run(["worktree", "list", "--porcelain"], root, { check: false })
  return list.stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length))
    .filter((p) => !paths.samePath(p, root))
}

export async function state(root: string): Promise<HooksState> {
  const others = await siblings(root)
  // In a linked worktree a relative path, which git resolves in each worktree to its own .githooks.
  const expected = others ? ".githooks" : paths.slashes(hooksDir(root))
  if (!HOOK_NAMES.every((h) => existsSync(join(hooksDir(root), h))))
    return { state: "missing", current: "", expected }
  const current = (await git.run(["config", "--get", "core.hooksPath"], root, { check: false })).stdout.trim()
  if (!current) return { state: "unset", current, expected }
  if (paths.samePath(paths.expand(current, root), hooksDir(root))) return { state: "ok", current, expected }
  if (/[\\/]\.githooks[\\/]?$/.test(current)) {
    const at = paths.expand(current, root)
    const sibling = others?.some((o) => paths.samePath(at, hooksDir(o)))
    if (!existsSync(at) || sibling) return { state: "moved", current, expected }
  }
  return { state: "other", current, expected }
}

/** Point core.hooksPath at this ops repo's hooks when it is unset or a moved copy of them; never over another
 * hooks path. Also makes the scripts executable (a kernel copy does not keep the mode). Returns what it did. */
export async function ensure(root: string): Promise<string | null> {
  const s = await state(root)
  if (s.state === "missing" || s.state === "other") return null
  if (process.platform !== "win32")
    for (const f of readdirSync(hooksDir(root)))
      try {
        chmodSync(join(hooksDir(root), f), 0o755)
      } catch {
        // a hook that cannot be made executable is reported by doctor
      }
  if (s.state === "ok") return null
  await git.run(["config", "core.hooksPath", s.expected], root)
  return s.state === "moved" ? `git hooks path moved to ${s.expected}` : `git hooks enabled (${s.expected})`
}
