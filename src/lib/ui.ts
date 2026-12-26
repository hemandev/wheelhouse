// Whether a kernel package's dependencies (ui/ or site/: their node_modules) match its bun.lock. After installing,
// the hash of bun.lock is stamped into node_modules; an upgrade that changes the lock makes the stamp stale, and
// the next use reinstalls. A stamp inside node_modules goes away with it.

import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type DepsState = "ok" | "missing" | "stale" | "no-ui"

const STAMP = ".wheelhouse-lock-hash"

function lockHash(dir: string): string | null {
  const lock = join(dir, "bun.lock")
  if (!existsSync(lock)) return null
  return createHash("sha256").update(readFileSync(lock, "utf-8").replaceAll("\r\n", "\n")).digest("hex")
}

/** ok, missing (never installed), stale (installed from another bun.lock, or before stamps), no-ui (no package). */
export function depsState(root: string, pkg = "ui"): DepsState {
  const dir = join(root, pkg)
  if (!existsSync(join(dir, "package.json"))) return "no-ui"
  if (!existsSync(join(dir, "node_modules"))) return "missing"
  const stamp = join(dir, "node_modules", STAMP)
  const stamped = existsSync(stamp) ? readFileSync(stamp, "utf-8").trim() : ""
  return stamped && stamped === lockHash(dir) ? "ok" : "stale"
}

/** Record that <pkg>/node_modules now matches <pkg>/bun.lock. */
export function markInstalled(root: string, pkg = "ui") {
  const dir = join(root, pkg)
  const hash = lockHash(dir)
  if (hash && existsSync(join(dir, "node_modules")))
    writeFileSync(join(dir, "node_modules", STAMP), `${hash}\n`)
}
