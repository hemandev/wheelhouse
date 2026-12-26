// Where things live, the same way on macOS, Linux and Windows.

import { mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path"

/** The ops repo (or template checkout) this kernel belongs to: two levels above src/lib. */
export function root(): string {
  const override = process.env.WHEELHOUSE_ROOT
  return override ? resolve(override) : resolve(import.meta.dir, "..", "..")
}

/** Per-checkout machine state, gitignored: session notes, baselines, caches. */
export function cacheDir(base: string = root()): string {
  const d = join(base, ".cache")
  mkdirSync(d, { recursive: true })
  return d
}

/** Per-user state outside any repo: template and skill caches. */
export function stateDir(): string {
  const override = process.env.WHEELHOUSE_STATE_DIR
  let d: string
  if (override) d = override
  else if (process.platform === "win32")
    d = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "wheelhouse")
  else d = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "wheelhouse")
  mkdirSync(d, { recursive: true })
  return d
}

/** ~ and $VAR / ${VAR} / %VAR% expanded; relative paths resolved against base. */
export function expand(p: string, base: string = root()): string {
  let s = String(p)
  if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) s = homedir() + s.slice(1)
  s = s.replaceAll(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => process.env[a ?? b] ?? m)
  s = s.replaceAll(/%(\w+)%/g, (m, a) => process.env[a] ?? m)
  return normalize(isAbsolute(s) ? s : resolve(base, s))
}

/** An absolute path with symlinks resolved (macOS /tmp is /private/tmp), also for paths that do not exist yet. */
export function canonical(p: string): string {
  const abs = resolve(p)
  let base = abs
  const rest: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(base), ...rest.toReversed())
    } catch {
      const parent = dirname(base)
      if (parent === base) return abs
      rest.push(basename(base))
      base = parent
    }
  }
}

function norm(p: string): string {
  const n = canonical(p)
  return process.platform === "win32" ? n.toLowerCase() : n
}

/** True if child is parent or inside it. */
export function isWithin(child: string, parent: string): boolean {
  const c = norm(child)
  const p = norm(parent)
  if (c === p) return true
  const rel = relative(p, c)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

/** True if both name the same place (symlinks resolved; case-insensitive on Windows). */
export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b)
}

/** child relative to parent, with forward slashes. */
export function relPosix(child: string, parent: string): string {
  const rel = relative(canonical(parent), canonical(child))
  return (rel || ".").split(sep).join("/")
}

/** A path for display: the home folder as ~. */
export function short(p: string): string {
  const home = homedir()
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p
}

/** A command on PATH, read at call time (Bun.which alone keeps the PATH the process started with). */
export function which(name: string): string | null {
  return Bun.which(name, { PATH: process.env.PATH ?? "" })
}

/** Forward slashes, for matching. */
export function slashes(p: string): string {
  return String(p).replaceAll("\\", "/")
}

/** The bun running this process, else the one on PATH. */
export function bunPath(): string | null {
  return basename(process.execPath).toLowerCase().startsWith("bun") ? process.execPath : which("bun")
}

/**
 * An environment whose PATH has the running bun's folder, so a shell line that says `bun ...` finds it when the
 * harness started the hook with a PATH that lacks it (the launcher found bun in ~/.bun/bin). Put first, so the
 * line runs the same bun as wheelhouse. Returns a copy; the key keeps its case (`Path` on Windows).
 */
export function withBunOnPath(
  env: Record<string, string | undefined>,
  bun: string | null = bunPath(),
): Record<string, string | undefined> {
  if (!bun) return { ...env }
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH"
  const dir = dirname(bun)
  const parts = (env[key] ?? "").split(delimiter).filter(Boolean)
  if (parts.some((p) => samePath(p, dir))) return { ...env }
  return { ...env, [key]: [dir, ...parts].join(delimiter) }
}
