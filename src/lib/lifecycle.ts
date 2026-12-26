// A record's life after the work: what looks finished, snoozing, and the opt-in automatic close and archive.
//
//   looks finished   a workstream whose pull requests are all merged (or closed, at least one merged) with at most
//                    two Plan items left; one with every Plan item ticked and three quiet days; a record whose
//                    ticket is done (`records.ticket_done`, a command); an investigation a done workstream links
//   snooze           `wh record snooze <slug> <days>`: hidden from "looks finished", tidy and automatic changes
//   auto_close       records.auto_close: off | suggest (default: listed in the brief) | on (your own finished
//                    records close themselves, `outcome: pending`, and the next session drafts the Outcome)
//   archive          records.archive_after_days (default 0, off): your own open records quiet that long are archived
//
// The checks that need the network (pull requests, tickets) run in `wh sync` and `wh record health --online`; the
// brief reads the cache, .cache/records-health.json. Automatic changes touch only records whose latest session is
// yours, never a teammate's, and a new session reopens what they closed or archived.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Ops } from "./config.ts"
import { section } from "./manual.ts"
import * as paths from "./paths.ts"
import * as records from "./records.ts"
import { runCommand } from "./skills.ts"

export interface Health {
  finished: boolean
  why: string
  /** Pull requests named in the main file, with their state when it was checked online. */
  prs?: { url: string; state: string }[]
  at: string
}

export type AutoClose = "off" | "suggest" | "on"

export const healthFile = (root: string) => join(paths.cacheDir(root), "records-health.json")
export const snoozeFile = (root: string) => join(paths.cacheDir(root), "records-snooze.json")

function readJson<T>(f: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(f, "utf-8")) as T
  } catch {
    return fallback
  }
}

export function autoClose(cfg: Ops | null): AutoClose {
  const v = String(cfg?.get("records.auto_close") ?? "suggest")
  return v === "off" || v === "on" ? v : "suggest"
}

// ---- snooze --------------------------------------------------------------------------------------------------

/** Hide a record from "looks finished", tidy and automatic changes for `days` days. Returns the end date. */
export function snooze(root: string, record: records.Rec, days: number): string {
  if (!Number.isFinite(days) || days < 1)
    throw new records.RecordError("snooze needs a number of days (1 or more)")
  const until = records.localDate(new Date(Date.now() + days * 86_400_000))
  const all = readJson<Record<string, string>>(snoozeFile(root), {})
  all[record.key] = until
  writeFileSync(snoozeFile(root), `${JSON.stringify(all, null, 1)}\n`)
  return until
}

export function snoozed(root: string, record: records.Rec, today = records.localDate()): boolean {
  const until = readJson<Record<string, string>>(snoozeFile(root), {})[record.key]
  return Boolean(until && until >= today)
}

// ---- looks finished ------------------------------------------------------------------------------------------

const PR_LINK = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g

/** Ticked and unticked items in a workstream's Plan section (the whole file when it has none). */
export function planCounts(text: string): { ticked: number; unticked: number } {
  const plan = section(text, "Plan") || text
  return {
    ticked: (plan.match(/^\s*[-*] \[[xX]\]/gm) ?? []).length,
    unticked: (plan.match(/^\s*[-*] \[ \]\s*\S/gm) ?? []).length,
  }
}

/** Pull request links in a record's main file, once each. */
export function prLinks(text: string): string[] {
  return [...new Set([...text.matchAll(PR_LINK)].map((m) => m[0]))]
}

async function prState(url: string): Promise<string> {
  const m = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url)
  if (!m || !paths.which("gh")) return "unknown"
  try {
    const r = await runCommand(
      `gh pr view ${m[2]} --repo ${m[1]} --json state --jq .state`,
      process.cwd(),
      15_000,
    )
    return r.code === 0 ? r.out.trim().toLowerCase() || "unknown" : "unknown"
  } catch {
    return "unknown"
  }
}

async function ticketDone(cfg: Ops | null, ticket: string): Promise<boolean> {
  const cmd = cfg?.get("records.ticket_done")
  if (typeof cmd !== "string" || !cmd.trim() || !/^[\w.#-]+$/.test(ticket)) return false
  try {
    return (await runCommand(cmd.replaceAll("{ticket}", ticket), process.cwd(), 15_000)).code === 0
  } catch {
    return false
  }
}

/** Whether a record looks finished, and why. `online` also asks the code host and the tracker. */
export async function check(
  root: string,
  cfg: Ops | null,
  record: records.Rec,
  opts: { online?: boolean; all?: records.Rec[]; previous?: Health } = {},
): Promise<Health> {
  const at = new Date().toISOString()
  const text = existsSync(record.main) ? readFileSync(record.main, "utf-8") : ""
  const all = opts.all ?? records.allRecords(root)
  if (record.kind === "investigation") {
    const done = all.find((w) => w.kind === "workstream" && w.status === "done" && w.linksTo(record))
    if (done) return { finished: true, why: `the workstream built on it is done (${done.slug})`, at }
  }
  if (record.ticket) {
    if (opts.online && (await ticketDone(cfg, record.ticket)))
      return { finished: true, why: `${record.ticket} is done`, at }
    if (!opts.online && opts.previous?.finished && opts.previous.why.includes(record.ticket))
      return opts.previous
  }
  if (record.kind !== "workstream") return { finished: false, why: "", at }
  const { ticked, unticked } = planCounts(text)
  const links = prLinks(text)
  let prs = opts.previous?.prs?.filter((p) => links.includes(p.url))
  if (opts.online && links.length)
    prs = await Promise.all(links.map(async (url) => ({ url, state: await prState(url) })))
  if (prs?.length && prs.length === links.length) {
    const merged = prs.filter((p) => p.state === "merged")
    if (merged.length && prs.every((p) => p.state === "merged" || p.state === "closed") && unticked <= 2)
      return {
        finished: true,
        why: `${merged.length === 1 ? "its pull request is" : `all ${prs.length} pull requests are`} merged or closed${unticked ? `; ${unticked} Plan item(s) left` : ""}`,
        prs,
        at,
      }
  }
  if (ticked > 0 && unticked === 0 && record.daysIdle() >= 3)
    return { finished: true, why: `every Plan item is ticked; quiet for ${record.daysIdle()} days`, prs, at }
  return { finished: false, why: "", prs, at }
}

export function cached(root: string): Record<string, Health> {
  return readJson<Record<string, Health>>(healthFile(root), {})
}

/** Check every open or paused record, and cache the result for the brief. */
export async function refresh(root: string, cfg: Ops | null, opts: { online?: boolean } = {}) {
  const all = records.allRecords(root)
  const before = cached(root)
  const out: Record<string, Health> = {}
  for (const r of all) {
    if (r.status !== "open" && r.status !== "paused") continue
    out[r.key] = await check(root, cfg, r, { online: opts.online, all, previous: before[r.key] })
  }
  writeFileSync(healthFile(root), `${JSON.stringify(out, null, 1)}\n`)
  return out
}

/** Open or paused records that look finished and are not snoozed, with why. */
export function looksFinished(
  root: string,
  today = records.localDate(),
): { record: records.Rec; why: string }[] {
  const health = cached(root)
  return records
    .allRecords(root)
    .filter(
      (r) =>
        (r.status === "open" || r.status === "paused") && health[r.key]?.finished && !snoozed(root, r, today),
    )
    .map((r) => ({ record: r, why: health[r.key]?.why ?? "" }))
}

// ---- automatic changes (opt-in) -------------------------------------------------------------------------------

/**
 * With `records.auto_close: on`, close your own records that look finished (`outcome: pending`, so the next session
 * drafts the Outcome); with `records.archive_after_days` above 0, archive your own open records quiet that long.
 * Never a teammate's record, never a snoozed one. Returns the slugs changed.
 */
export async function applyAuto(
  root: string,
  cfg: Ops | null,
  today: Date = new Date(),
): Promise<{ closed: string[]; archived: string[] }> {
  const me = await records.me(root, cfg)
  const out = { closed: [] as string[], archived: [] as string[] }
  const day = records.localDate(today)
  const mine = (r: records.Rec) => {
    const owner = r.owner()
    return !owner || owner === me
  }
  if (autoClose(cfg) === "on")
    for (const { record, why } of looksFinished(root, day)) {
      if (record.status !== "open" || !mine(record)) continue
      records.setStatus(record, "done", undefined, {
        note: `closed automatically: ${why}`,
        extra: { outcome: "pending" },
      })
      out.closed.push(record.slug)
    }
  const after = Number(cfg?.num("records.archive_after_days", 0) ?? 0)
  if (after > 0)
    for (const r of records.allRecords(root)) {
      if (r.status !== "open" || !mine(r) || snoozed(root, r, day) || r.daysIdle(today) < after) continue
      records.setStatus(r, "archived", undefined, {
        note: `no session for ${r.daysIdle(today)} days (archived automatically)`,
      })
      out.archived.push(r.slug)
    }
  return out
}

/** Records closed automatically whose Outcome (or Conclusion) is still to draft. */
export function outcomePending(root: string): records.Rec[] {
  return records
    .allRecords(root)
    .filter((r) => r.status === "done" && String(r.meta.outcome ?? "") === "pending")
}

/** Records archived in the last `days` days, from their `archived:` note. */
export function archivedRecently(root: string, days = 7, today: Date = new Date()): records.Rec[] {
  const since = records.localDate(new Date(today.getTime() - days * 86_400_000))
  return records
    .allRecords(root)
    .filter((r) => r.status === "archived" && String(r.meta.archived ?? "").slice(0, 10) >= since)
}
