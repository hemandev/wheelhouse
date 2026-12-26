// What a report needs from the ops repo it lives in: the repo's root, its report families (`reports.forms`) and its
// own shared components (`reports.kit`, imported as "@ops/report"). Read once per root and kept.

import { existsSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { parseForms, readConfig } from "../config.ts"
import type { ReportForm } from "../config.ts"

/** The ops repo a path is inside (the folder holding ops.yaml), or WHEELHOUSE_ROOT, or null. */
export function opsRoot(path: string): string | null {
  let d = resolve(path)
  for (;;) {
    if (existsSync(join(d, "ops.yaml"))) return d
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  const env = process.env.WHEELHOUSE_ROOT
  return env && existsSync(join(env, "ops.yaml")) ? resolve(env) : null
}

interface OpsReports {
  forms: ReportForm[]
  /** The kit folder, when the repo has one. */
  kit: string | null
}

const cache = new Map<string, OpsReports>()

export function opsReports(root: string | null): OpsReports {
  if (!root) return { forms: [], kit: null }
  const hit = cache.get(root)
  if (hit) return hit
  const config = readConfig(root)
  const reports = (config.reports ?? {}) as Record<string, unknown>
  const named = typeof reports.kit === "string" && reports.kit.trim() ? reports.kit.trim() : "report-kit"
  const dir = resolve(root, named)
  const inside = dir.startsWith(`${resolve(root)}/`) || dir.startsWith(`${resolve(root)}\\`)
  const kit = inside && existsSync(dir) && statSync(dir).isDirectory() ? dir : null
  const out = { forms: parseForms(reports.forms), kit }
  cache.set(root, out)
  return out
}

/** Forget what was read (tests, and `serve` after config.yaml changes). */
export function forgetOps() {
  cache.clear()
}

/** The file "@ops/report" (or "@ops/report/<path>") stands for, or null when the repo has no kit. */
export function kitEntry(root: string | null, spec: string): string | null {
  const { kit } = opsReports(root)
  if (!kit) return null
  const sub = spec === "@ops/report" ? "index" : spec.slice("@ops/report/".length)
  if (sub.includes("..")) return null
  for (const ext of ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"]) {
    const f = join(kit, sub + ext)
    if (existsSync(f) && statSync(f).isFile()) return f
  }
  return null
}

/** A form's label: the built-in ones, then the repo's families, else the name itself. */
export function formLabel(root: string | null, form: string, builtin: Record<string, string>): string {
  if (form in builtin) return builtin[form] ?? ""
  return opsReports(root).forms.find((f) => f.name === form)?.label ?? form
}
