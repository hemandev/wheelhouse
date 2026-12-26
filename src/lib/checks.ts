// Record checks at the end of a turn: what a later reader of a record changed this turn would trip over.
//
//   handoff      a session file's Hand-off says what is next but not what is "Only on this machine"
//   where        an investigation's session moved on but "Where it stands" in investigation.md did not
//   changes      plan.md's Goal or Plan changed (other than a tick) with nothing new under Changes
//   temp         a record points at a temp folder (/tmp, /var/folders): evidence that disappears
//   lint         the rest of `records.lint`'s findings
//
// Each finding has a stable key, so the hook nudges once per session and files a `check` signal; a temp path
// still there a turn after the nudge files one more.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "./git.ts"
import { section } from "./manual.ts"
import * as records from "./records.ts"

export interface Finding {
  /** Stable for this record and kind of problem: nudged and filed once per session. */
  key: string
  record: string
  kind: "handoff" | "where" | "changes" | "temp" | "lint"
  /** For the agent, at the next turn. Empty: file a signal only. */
  note: string
  /** For the signal: no record names, no private details. */
  evidence: string
}

const TEMP = /(?:^|[\s(`'"])(?:\/private)?(?:\/tmp\/|\/var\/folders\/)\S*/m
const TICK = /^(\s*[-*]\s+)\[[ xX]\]/gm
/**
 * Lint findings the checks above own, with better timing: lint flags a session just opened (its Hand-off is
 * still blank); the handoff check waits until it says what is next. "no session file" has its own signal.
 */
const OWN_CHECKS = /only on this machine|temp folder|^no session file$/i

/** A section of a markdown file with its checkboxes unticked, so a tick is not a change. */
function untick(text: string): string {
  return text.replaceAll(TICK, "$1[ ]").trim()
}

/** A Hand-off's "next" part and what follows "Only on this machine" (empty when missing or blank). */
export function splitHandoff(handoff: string): { next: string; only: string } {
  const at = handoff.search(/only on this machine/i)
  const before = at < 0 ? handoff : handoff.slice(0, at)
  const after = at < 0 ? "" : handoff.slice(at).replace(/^only on this machine[*:\s]*/i, "")
  return {
    next: before
      .replace(/[-*\s]+$/, "")
      .replace(/^[-*\s]*\**next\**:?\**/im, "")
      .trim(),
    only: after.trim(),
  }
}

async function atHead(recRoot: string, rel: string): Promise<string | null> {
  const r = await git.run(["show", `HEAD:${rel}`], recRoot, { check: false })
  return r.code === 0 ? r.stdout : null
}

/**
 * Findings for the records this session changed. `files` are the record-relative paths written this session;
 * the main file is compared with the last autosave (HEAD of the records worktree), so call this before autosave.
 */
export async function recordChecks(root: string, changed: Record<string, string[]>): Promise<Finding[]> {
  const out: Finding[] = []
  const recRoot = records.recordsDir(root)
  for (const [key, files] of Object.entries(changed)) {
    const dir = join(recRoot, ...key.split("/"))
    if (!existsSync(dir)) continue
    let rec: records.Rec
    try {
      rec = records.find(root, key.split("/")[1] as string)
    } catch {
      continue
    }
    const sessions = files.filter((f) => f.startsWith("sessions/") && f.endsWith(".md"))
    for (const s of sessions) {
      const path = join(dir, s)
      if (!existsSync(path)) continue
      const { next, only } = splitHandoff(section(readFileSync(path, "utf-8"), "Hand-off"))
      if (next && !only)
        out.push({
          key: `handoff:${key}/${s}`,
          record: key,
          kind: "handoff",
          note: `${key}/${s}: the Hand-off says what is next but not what is "Only on this machine" (uncommitted work, local data), or "none".`,
          evidence: "a session Hand-off without an Only on this machine line",
        })
    }
    const mainName = records.KINDS[rec.kind].main
    if (rec.kind === "investigation" && sessions.length && !files.includes(mainName))
      out.push({
        key: `where:${key}`,
        record: key,
        kind: "where",
        note: `${key}: a session moved on but "Where it stands" in ${mainName} did not; bring it up to date in a few lines.`,
        evidence: "an investigation session was written without updating Where it stands",
      })
    if (rec.kind === "workstream" && files.includes(mainName)) {
      const before = await atHead(recRoot, `${key}/${mainName}`)
      const now = readFileSync(rec.main, "utf-8")
      if (before !== null) {
        const moved = ["Goal", "Plan"].some((h) => untick(section(before, h)) !== untick(section(now, h)))
        if (moved && section(before, "Changes") === section(now, "Changes"))
          out.push({
            key: `changes:${key}:${untick(section(now, "Plan")).length}`,
            record: key,
            kind: "changes",
            note: `${key}: the Goal or Plan changed (not just a tick) with nothing new under Changes; add a line there (date · session · what changed · why).`,
            evidence: "a workstream Plan changed without a line under Changes",
          })
      }
    }
    for (const f of files) {
      const path = join(dir, f)
      if (!f.endsWith(".md") || !existsSync(path)) continue
      if (TEMP.test(readFileSync(path, "utf-8")))
        out.push({
          key: `temp:${key}/${f}`,
          record: key,
          kind: "temp",
          note: `${key}/${f} points at a temp folder: copy what it needs into the record's evidence/ and link that.`,
          evidence: "a record points at evidence in a temp folder",
        })
    }
    for (const p of records.lint(rec).filter((x) => !OWN_CHECKS.test(x.message)))
      out.push({
        key: `lint:${key}:${p.file}:${p.message}`,
        record: key,
        kind: "lint",
        note: "",
        evidence: `record lint: ${p.message.replaceAll(/[\w./-]*\d{4}-\d{2}-\d{2}-[\w.-]+/g, "<record>")}`,
      })
  }
  return out
}
