// The data step of a report: data.ts exports `default async function data(ctx)`; what it returns is `data` in the
// MDX. ctx reads files relative to the report folder and records checks; a failed check fails the build, so every
// number the prose states can be tied to the evidence it comes from.

import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

export type Row = Record<string, string | number | boolean | null>

export interface Check {
  label: string
  ok: boolean
  detail: string
}

export interface DataContext {
  // The report folder.
  dir: string
  readText: (path: string) => string
  readJSON: <T = unknown>(path: string) => T
  // CSV with a header row. Numbers, true/false and empty cells are typed unless `typed: false`.
  readCSV: (path: string, opts?: { typed?: boolean }) => Row[]
  // Check that a value the prose states is what the data says. A failure fails the build.
  eq: (actual: unknown, expected: unknown, label: string) => void
  // The same, for numbers that may differ by up to `tolerance`.
  near: (actual: number, expected: number, tolerance: number, label: string) => void
  fail: (message: string) => void
}

export class DataError extends Error {
  override name = "DataError"
  constructor(
    message: string,
    public checks: Check[],
  ) {
    super(message)
  }
}

export function parseCSV(text: string, typed = true): Row[] {
  const rows: string[][] = []
  let field = ""
  let row: string[] = []
  let quoted = false
  const src = text.replace(/^\uFEFF/, "")
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === ",") {
      row.push(field)
      field = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else field += c
  }
  if (field !== "" || row.length) {
    row.push(field)
    rows.push(row)
  }
  const [header, ...body] = rows.filter((r) => r.some((f) => f !== ""))
  if (!header) return []
  const cast = (v: string): Row[string] => {
    if (!typed) return v
    const t = v.trim()
    if (t === "") return null
    if (/^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return Number(t)
    if (t === "true") return true
    if (t === "false") return false
    return v
  }
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), cast(r[i] ?? "")])))
}

const show = (v: unknown) =>
  typeof v === "string" || (v && typeof v === "object") ? JSON.stringify(v) : String(v)

export function makeContext(dir: string): { ctx: DataContext; checks: Check[] } {
  const checks: Check[] = []
  const resolvePath = (p: string) => {
    const abs = isAbsolute(p) ? p : join(dir, p)
    if (!existsSync(abs))
      throw new Error(`data.ts: ${p} does not exist (paths are relative to the report folder)`)
    return abs
  }
  const ctx: DataContext = {
    dir,
    readText: (p) => readFileSync(resolvePath(p), "utf-8"),
    readJSON: <T>(p: string) => JSON.parse(readFileSync(resolvePath(p), "utf-8")) as T,
    readCSV: (p, opts) => parseCSV(readFileSync(resolvePath(p), "utf-8"), opts?.typed ?? true),
    eq(actual, expected, label) {
      const ok = Bun.deepEquals(actual, expected)
      checks.push({
        label,
        ok,
        detail: ok ? show(actual) : `expected ${show(expected)}, got ${show(actual)}`,
      })
    },
    near(actual, expected, tolerance, label) {
      const ok = Math.abs(actual - expected) <= tolerance
      checks.push({
        label,
        ok,
        detail: ok ? show(actual) : `expected ${expected} ± ${tolerance}, got ${actual}`,
      })
    },
    fail(message) {
      checks.push({ label: message, ok: false, detail: "failed" })
    },
  }
  return { ctx, checks }
}

export async function runData(
  dir: string,
  load: (file: string) => Promise<Record<string, unknown>>,
): Promise<{ data: Record<string, unknown>; checks: Check[] }> {
  const file = ["data.ts", "data.tsx", "data.js"].map((f) => join(dir, f)).find((f) => existsSync(f))
  if (!file) return { data: {}, checks: [] }
  const mod = await load(file)
  const fn = mod.default
  if (typeof fn !== "function")
    throw new TypeError(
      `${relative(dir, file)}: export a default function: export default async function data(ctx) {}`,
    )
  const { ctx, checks } = makeContext(dir)
  const data = ((await fn(ctx)) ?? {}) as Record<string, unknown>
  const failed = checks.filter((c) => !c.ok)
  if (failed.length)
    throw new DataError(
      `${failed.length} data ${failed.length === 1 ? "check" : "checks"} failed:\n${failed.map((c) => `  ✗ ${c.label}: ${c.detail}`).join("\n")}`,
      checks,
    )
  return { data, checks }
}
