// The `wh` command `wh setup shim` writes onto PATH. It runs the ops repo you are in: it walks up from the current
// folder to the first one with ops.yaml and src/cli.ts (an ops repo, or a worktree of one on another branch) and
// runs that repo's kernel; outside any ops repo it runs the one it was installed from. Without this, `wh` run in
// another ops repo would silently act on the first one.
//
// The shim carries a version. Session start (and `wh doctor --fix`) keeps it current: an older wheelhouse shim on
// PATH is rewritten in place with the same fallback, and when there is no `wh` at all one is installed into the
// default folder if that folder is on PATH. Another program called `wh` is never touched.

import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { which } from "./paths.ts"

/** A line every shim carries, so doctor can tell it from another program called `wh`. */
export const SHIM_MARK = "wheelhouse shim"
/** Bumped whenever the shim's own text changes; an older one on PATH is rewritten. */
export const SHIM_VERSION = 2

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** The POSIX sh shim; `cli` is the fallback src/cli.ts. */
export function posix(cli: string): string {
  return `#!/bin/sh
# ${SHIM_MARK} v${SHIM_VERSION} (wh setup shim): runs the ops repo you are in, else the one it was installed from.
d=$PWD
while [ -n "$d" ]; do
  if [ -f "$d/ops.yaml" ] && [ -f "$d/src/cli.ts" ]; then exec bun "$d/src/cli.ts" "$@"; fi
  [ "$d" = / ] && break
  d=\${d%/*}
  [ -z "$d" ] && d=/
done
exec bun ${shQuote(cli)} "$@"
`
}

/** The Windows cmd shim, the same walk up; `cli` is the fallback src/cli.ts. */
export function cmd(cli: string): string {
  return [
    "@echo off",
    `rem ${SHIM_MARK} v${SHIM_VERSION} (wh setup shim): runs the ops repo you are in, else the one it was installed from.`,
    "setlocal",
    'set "d=%CD%"',
    ":up",
    'if exist "%d%\\ops.yaml" if exist "%d%\\src\\cli.ts" goto found',
    'for %%I in ("%d%\\..") do set "p=%%~fI"',
    'if /i "%p%"=="%d%" goto fallback',
    'set "d=%p%"',
    "goto up",
    ":found",
    'bun "%d%\\src\\cli.ts" %*',
    "exit /b %errorlevel%",
    ":fallback",
    `bun "${cli}" %*`,
    "exit /b %errorlevel%",
    "",
  ].join("\r\n")
}

/** The shim text for a file at `file` (a .cmd on Windows), with `cli` as its fallback. */
export function text(file: string, cli: string): string {
  return file.toLowerCase().endsWith(".cmd") ? cmd(cli) : posix(cli)
}

/** The folder `wh setup shim` writes into by default. */
export function defaultDir(home: string = homedir()): string {
  return join(home, process.platform === "win32" ? "bin" : join(".local", "bin"))
}

/** The file name of the shim in a folder. */
export function fileIn(dir: string): string {
  return join(dir, process.platform === "win32" ? "wh.cmd" : "wh")
}

/** Write the shim into `dir` (created if missing), atomically; returns the file. */
export function install(dir: string, cli: string): string {
  mkdirSync(dir, { recursive: true })
  const file = fileIn(dir)
  writeShim(file, text(file, cli))
  return file
}

/** Replace a shim file's content in one step (a temp file renamed over it), keeping it executable. */
function writeShim(file: string, body: string) {
  let target = file
  try {
    target = realpathSync(file)
  } catch {
    // a new file
  }
  const tmp = `${target}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, body, { mode: 0o755 })
    if (process.platform !== "win32") chmodSync(tmp, 0o755)
    renameSync(tmp, target)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // never written
    }
    throw error
  }
}

function head(path: string): string | null {
  try {
    const fd = openSync(path, "r")
    try {
      const buf = Buffer.alloc(4096)
      return buf.toString("utf-8", 0, readSync(fd, buf, 0, buf.length, 0))
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

/**
 * Which shim a file's text is: its version (the marked line's `vN`; a marked line without one is 1, the 0.7.6
 * shim; the two-line launcher before it is 0), or null when it is not a wheelhouse shim at all.
 */
export function versionOf(body: string): number | null {
  const marked = new RegExp(`${SHIM_MARK}(?: v(\\d+))?`).exec(body)
  if (marked) return marked[1] ? Number(marked[1]) : 1
  if (/bun\s+"[^"]*src[\\/]cli\.ts"/.test(body)) return 0
  return null
}

/** The src/cli.ts a shim falls back to (outside any ops repo), or null when it names none. */
export function fallbackOf(body: string): string | null {
  const quoted = /exec bun '((?:[^']|'\\'')*)' "\$@"\s*$/.exec(body)
  if (quoted?.[1]) return quoted[1].replaceAll(`'\\''`, "'")
  const all = [...body.matchAll(/bun\s+"([^"%$]*src[\\/]cli\.ts)"/g)]
  return all.at(-1)?.[1] ?? null
}

export type Kind = "shim" | "old-shim" | "none" | "other"

/** What `wh` on PATH is: the current shim, an older wheelhouse shim, nothing, or another program. */
export function onPath(): { kind: Kind; path: string | null } {
  const path = which("wh")
  if (!path) return { kind: "none", path }
  const body = head(path)
  if (body === null) return { kind: "other", path }
  const v = versionOf(body)
  if (v === null) return { kind: "other", path }
  return { kind: v >= SHIM_VERSION ? "shim" : "old-shim", path }
}

/** Whether a folder is on PATH. */
export function dirOnPath(dir: string, path: string = process.env.PATH ?? ""): boolean {
  return path.split(delimiter).some((p) => p && resolve(p) === resolve(dir))
}

export interface Refresh {
  action: "current" | "updated" | "installed" | "skipped"
  path: string | null
  detail: string
}

/**
 * Keep the `wh` command current. An older wheelhouse shim on PATH is rewritten in place, keeping the ops repo it
 * falls back to (or this one's, when that is gone). With `install`, a missing `wh` is installed into `dir` (the
 * default folder) when that folder is on PATH. Never touches another program called `wh`, never throws.
 */
export function refresh(root: string, opts: { install?: boolean; dir?: string } = {}): Refresh {
  const own = join(root, "src", "cli.ts")
  if (process.env.WHEELHOUSE_NO_SHIM === "1")
    return { action: "skipped", path: null, detail: "WHEELHOUSE_NO_SHIM=1" }
  try {
    const found = onPath()
    if (found.kind === "shim") return { action: "current", path: found.path, detail: "" }
    if (found.kind === "other")
      return { action: "skipped", path: found.path, detail: "another program called wh is first on PATH" }
    if (found.kind === "old-shim" && found.path) {
      const body = readFileSync(found.path, "utf-8")
      const was = fallbackOf(body)
      const cli = was && existsSync(was) ? was : own
      writeShim(found.path, text(found.path, cli))
      return { action: "updated", path: found.path, detail: cli }
    }
    if (!opts.install) return { action: "skipped", path: null, detail: "no wh on PATH" }
    const dir = opts.dir ?? defaultDir()
    if (!dirOnPath(dir)) return { action: "skipped", path: null, detail: `${dir} is not on PATH` }
    if (existsSync(fileIn(dir)))
      return { action: "skipped", path: fileIn(dir), detail: "a wh file is there but not found on PATH" }
    mkdirSync(dirname(fileIn(dir)), { recursive: true })
    return { action: "installed", path: install(dir, own), detail: own }
  } catch (error) {
    return { action: "skipped", path: null, detail: (error as Error).message }
  }
}
