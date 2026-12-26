// What worktrees.ts (mirrors and their worktrees) and clones.ts (a sandbox's fast clones) share: where worktrees
// live, the machine state in .cache/wt/, and the shape of a listed worktree.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import * as paths from "./paths.ts"
import * as records from "./records.ts"
import { setFrontMatterLine } from "./yaml.ts"

export class WorktreeError extends Error {
  override name = "WorktreeError"
}

export function wtRoot(root: string): string {
  return join(root, "wt")
}

export function wtPath(root: string, repo: string, slug: string): string {
  return join(wtRoot(root), repo, slug)
}

/** "repo/slug" → [repo, slug]. */
export function parseId(id: string): [string, string] {
  const [repo, slug, ...rest] = id.split("/")
  if (!repo || !slug || rest.length) throw new WorktreeError(`name a worktree as <repo>/<slug>, not ${id}`)
  return [repo, slug]
}

export interface Entry {
  created: string
  standing?: boolean
  ref?: string
  /** A sandbox's fast clone (clones.ts), not a worktree of a mirror. */
  clone?: boolean
}

const stateFile = (root: string) => join(paths.cacheDir(root), "wt", "worktrees.json")

export function readState(root: string): Record<string, Entry> {
  try {
    return JSON.parse(readFileSync(stateFile(root), "utf-8")) as Record<string, Entry>
  } catch {
    return {}
  }
}

export function writeState(root: string, state: Record<string, Entry>) {
  mkdirSync(dirname(stateFile(root)), { recursive: true })
  writeFileSync(stateFile(root), `${JSON.stringify(state, null, 1)}\n`)
}

export type Step = "install" | "codegen"

export interface InstallState {
  started: string
  done: boolean
  code: number | null
  /** Not done, and the process that ran it is gone (killed, the machine slept): it will never finish. */
  died: boolean
  log: string
}

export interface Worktree {
  id: string
  repo: string
  slug: string
  path: string
  head: string | null
  branch: string | null
  standing: boolean
  createdBranch: boolean
  /** Commits on HEAD that no remote branch has. */
  unpushed: number
  changes: number
  records: string[]
  install: InstallState | null
  codegen: InstallState | null
  /** Other worktrees of the mirror inside this one (an ops repo's records/ mount): never removed with it. */
  holds?: string[]
}

/** List a worktree in a record's front matter (`worktrees:`). */
export function attach(root: string, id: string, recordRef: string): records.Rec {
  parseId(id)
  const r = records.find(root, recordRef)
  const ids = Array.isArray(r.meta.worktrees) ? r.meta.worktrees.map(String) : []
  if (!ids.includes(id)) {
    const text = readFileSync(r.main, "utf-8")
    writeFileSync(r.main, setFrontMatterLine(text, "worktrees", JSON.stringify([...ids, id])))
  }
  return r
}
