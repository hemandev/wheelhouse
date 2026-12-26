// Small helpers shared by the site and the report builder: slugs, dates, escaping, file walking.

import { readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"

export class SiteError extends Error {
  override name = "SiteError"
}

export class UsageError extends Error {
  override name = "UsageError"
}

export function slugify(text: string): string {
  return (
    text
      .normalize("NFKD")
      .replaceAll(/[\u0300-\u036F]/g, "")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "x"
  )
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

const pad2 = (n: number) => String(n).padStart(2, "0")

// Local date as YYYY-MM-DD.
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function normDate(value: unknown): string {
  if (value instanceof Date) return localDate(value)
  const s = value == null ? "" : String(value)
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/)
  return m?.[1] ?? ""
}

// Whole days from `date` (YYYY-MM-DD) to `now`.
export function daysSince(date: string, now: Date): number {
  if (!date) return Number.POSITIVE_INFINITY
  const [y, m, d] = date.split("-").map(Number)
  const then = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((today.getTime() - then.getTime()) / 86_400_000)
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export function formatDate(date: string, withYear = true): string {
  const [y, m, d] = date.split("-").map(Number)
  if (!y || !m || !d) return date
  return withYear ? `${d} ${MONTHS[m - 1]} ${y}` : `${d} ${MONTHS[m - 1]}`
}

export function relativeDay(date: string, now: Date): string {
  const n = daysSince(date, now)
  if (!Number.isFinite(n)) return ""
  if (n <= 0) return "today"
  if (n === 1) return "yesterday"
  if (n < 14) return `${n} days ago`
  if (n < 60) return `${Math.round(n / 7)} weeks ago`
  return formatDate(date)
}

export function walkFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let names: string[]
    try {
      names = readdirSync(d).toSorted()
    } catch {
      return
    }
    for (const n of names) {
      if (n === ".DS_Store" || n === "Thumbs.db" || n === "node_modules") continue
      const p = join(d, n)
      const st = statSync(p)
      if (st.isDirectory()) walk(p)
      else out.push(p)
    }
  }
  walk(dir)
  return out
}

// A path relative to `from`, always with forward slashes (for URLs and output).
export function posixRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join("/")
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10_240 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

// Simple args: positionals, `--flag value`, `--flag=value`, and boolean flags named in `booleans`.
export function parseArgs(argv: string[], booleans: string[] = []) {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ""
    if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2)
      if (eq > 0) flags[name] = a.slice(eq + 1)
      else if (booleans.includes(name)) flags[name] = true
      else {
        const v = argv[i + 1]
        if (v == null || v.startsWith("--")) throw new UsageError(`--${name} needs a value`)
        flags[name] = v
        i++
      }
    } else positional.push(a)
  }
  return { positional, flags }
}
