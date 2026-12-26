// Loads ops.yaml, config.yaml (+ config.local.yaml) and repos.yaml into one object.
//
// ops.yaml     name, mode (solo | team), records (branch: on their own branch), template source and version.
//              Written by `wh ops new`.
// config.yaml  settings for this ops repo; config.local.yaml (gitignored) is layered on top, key by key.
// repos.yaml   the repos this ops repo steers: `path:` (worked on in place) or `url:` (mirrored, with worktrees
//              under wt/<repo>/<slug>; decision 0012).

import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as paths from "./paths.ts"
import { looksLikeSecret } from "./scan.ts"
import { YamlError, asList, isMap, parseMap, stringify } from "./yaml.ts"
import type { YamlMap } from "./yaml.ts"

export const MODES = ["solo", "team"] as const
export type Mode = (typeof MODES)[number]

export class ConfigError extends Error {
  override name = "ConfigError"
}

export interface Repo {
  name: string
  about: string
  path: string | null
  url: string | null
  protect: string[]
  kind: "path" | "url"
  /** url repos: keep a standing worktree at the default branch (default true). */
  standing: boolean
  /** url repos: the default branch, when the remote's HEAD should not decide. */
  defaultBranch: string | null
  /** url repos: run in a new worktree, in the background. */
  install: string | null
  codegen: string | null
  /** url repos: "Name <email>" for commits in its worktrees. */
  identity: string | null
  /** url repos: where pull request N's head is, e.g. refs/pull/{n}/head (default by host). */
  prRef: string | null
  /** url repos: `auto` (default) mirrors it in the background; `on-request` only when someone asks for it. */
  clone: "auto" | "on-request"
  /** url repos: roughly how big a clone is ("1.5 GB"), said before cloning one on request. */
  sizeHint: string | null
  /** url repos: per-person files (an .env, local data) linked into every worktree from the state folder. */
  localFiles: string[]
  /** url repos: paths tools write that never count as a change (gitignore patterns, added to the defaults). */
  exclude: string[]
  /** url repos: `new` runs codegen after install in a new worktree (default); `demand` only with `wh wt run`. */
  codegenOn: "new" | "demand"
}

const REPO_KEYS = new Set(["path", "url", "about", "protect"])
const URL_KEYS = new Set([
  "standing",
  "default_branch",
  "install",
  "codegen",
  "identity",
  "pr_ref",
  "clone",
  "size_hint",
  "local_files",
  "exclude",
  "codegen_on",
])

/** A url: value wheelhouse will clone: no credentials, query or fragment in it. */
export function checkRepoUrl(name: string, url: string) {
  const u = url.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*:[^/@\s]*@/i.test(u))
    throw new ConfigError(
      `repos.yaml: ${name}: url carries a password; use a credential helper or an SSH URL`,
    )
  if (/^https?:\/\/[^/]*[?#]|^https?:\/\/.*[?#]/i.test(u))
    throw new ConfigError(`repos.yaml: ${name}: url has a query or fragment; give the repository URL only`)
}

/**
 * The gitignored layer, held to a higher standard than a shared file: a regular file (not a symlink), owned by
 * you, writable by nobody else. A local file that anyone on the machine could switch is not a private one.
 */
function loadLocal(file: string): YamlMap {
  if (!existsSync(file)) return {}
  const name = file.split(/[\\/]/).pop() ?? file
  let st
  try {
    st = lstatSync(file)
  } catch {
    return {}
  }
  if (!st.isFile())
    throw new ConfigError(`${name} is not a regular file; make it one (it is read as your private settings)`)
  // Windows stat reports every file as mode 666: the owner/permission bits carry no meaning there.
  if (process.platform !== "win32") {
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined
    if (uid !== undefined && st.uid !== uid)
      throw new ConfigError(`${name} belongs to uid ${st.uid}, not you; copy it to a file of your own`)
    // eslint-disable-next-line no-bitwise -- file permission bits, not a boolean operator
    if ((st.mode & 0o022) !== 0)
      throw new ConfigError(`${name} is writable by others (mode ${st.mode.toString(8)}); chmod 600 ${name}`)
  }
  return load(file)
}

/** A copy of the map without `key`. */
const strip = (node: YamlMap, key: string): YamlMap =>
  Object.fromEntries(Object.entries(node).filter(([k]) => k !== key)) as YamlMap

/** A copy of `data` without the key at `dotted`, pruning the empty parents it leaves; the input when absent. */
function without(data: YamlMap, dotted: string): YamlMap {
  const parts = dotted.split(".")
  const walk = (node: YamlMap, i: number): YamlMap => {
    const head = parts[i]
    if (head === undefined || !(head in node)) return node
    if (i === parts.length - 1) return strip(node, head)
    const child = node[head]
    if (!isMap(child)) return node
    const next = walk(child, i + 1)
    return Object.keys(next).length ? { ...node, [head]: next } : strip(node, head)
  }
  return walk(data, 0)
}

function load(file: string): YamlMap {
  if (!existsSync(file)) return {}
  const name = file.split(/[\\/]/).pop() ?? file
  let data: YamlMap
  try {
    data = parseMap(readFileSync(file, "utf-8"), name)
  } catch (error) {
    if (error instanceof YamlError) throw new ConfigError(`${name}: ${error.message}`)
    throw error
  }
  refuseSecrets(data, name)
  return data
}

function refuseSecrets(value: unknown, where: string) {
  if (Array.isArray(value)) for (const v of value) refuseSecrets(v, where)
  else if (isMap(value)) for (const [k, v] of Object.entries(value)) refuseSecrets(v, `${where}: ${k}`)
  else if (typeof value === "string" && looksLikeSecret(value))
    throw new ConfigError(`${where} looks like a credential; secrets never go in config files`)
}

function merge(base: YamlMap, over: YamlMap): YamlMap {
  const out: YamlMap = { ...base }
  for (const [k, v] of Object.entries(over)) {
    const b = out[k]
    out[k] = isMap(v) && isMap(b) ? merge(b, v) : v
  }
  return out
}

export interface LocalCheck {
  id: string
  run: string
  fix: string
  optional: boolean
  /** Runs only under `wh doctor --online`: it reaches the network or another machine's state. */
  online: boolean
}

/** A one-time step for each checkout (`migrations:` in config.yaml), run by src/lib/migrations.ts. */
export interface Migration {
  id: string
  run: string
  why: string
  /** Seconds. */
  timeout: number
}

export const MIGRATION_ID = /^[a-z0-9][a-z0-9.-]*$/
export const MIGRATION_TIMEOUT = 60
const MIGRATION_KEYS = new Set(["id", "run", "why", "timeout"])

export class Ops {
  readonly root: string
  readonly ops: YamlMap
  readonly config: YamlMap
  readonly repos: Repo[]
  readonly mode: Mode

  /** Keys the team file may not set (`local_only`, plus `me`, always) and the local file may not set
   * (`team_only`), declared in config.yaml so the lists themselves cannot be widened locally. */
  readonly dropped: { local: string[]; team: string[] }

  constructor(root: string = paths.root()) {
    this.root = root
    this.ops = load(join(root, "ops.yaml"))
    let team = load(join(root, "config.yaml"))
    let local = loadLocal(join(root, "config.local.yaml"))
    const teamOnly = asList(team.team_only)
    const localOnly = [...new Set([...asList(team.local_only), "me"])]
    const dropped = { local: [] as string[], team: [] as string[] }
    // A safety ceiling must not be raisable from a gitignored file, and per-person keys are not the team's to
    // set: both sides lose those subtrees, and doctor says what was ignored.
    for (const k of localOnly) {
      const next = without(team, k)
      if (next !== team) {
        team = next
        dropped.team.push(k)
      }
    }
    for (const k of teamOnly) {
      const next = without(local, k)
      if (next !== local) {
        local = next
        dropped.local.push(k)
      }
    }
    this.dropped = {
      local: dropped.local.toSorted(),
      team: dropped.team.toSorted(),
    }
    this.config = merge(team, local)
    // repos.local.yaml (gitignored) is yours alone: it adds repos, or changes keys of the team's, key by key.
    this.repos = this.parseRepos(merge(load(join(root, "repos.yaml")), load(join(root, "repos.local.yaml"))))
    const mode = this.ops.mode ?? "solo"
    if (!MODES.includes(mode as Mode))
      throw new ConfigError(`ops.yaml: mode must be one of ${MODES.join(", ")}, not ${JSON.stringify(mode)}`)
    this.mode = mode as Mode
  }

  get isOpsRepo(): boolean {
    return existsSync(join(this.root, "ops.yaml"))
  }

  get name(): string {
    return String(this.ops.name ?? this.root.split(/[\\/]/).pop())
  }

  get template(): YamlMap {
    return isMap(this.ops.template) ? this.ops.template : {}
  }

  get version(): string {
    return String(this.template.version ?? "")
  }

  get(dotted: string, fallback?: unknown): unknown {
    let node: unknown = this.config
    for (const part of dotted.split(".")) {
      if (!isMap(node) || !(part in node)) return fallback
      node = node[part]
    }
    return node ?? fallback
  }

  num(dotted: string, fallback: number): number {
    const v = Number(this.get(dotted, fallback))
    return Number.isFinite(v) ? v : fallback
  }

  /** A duration in minutes: a number (minutes) or a string such as "45m", "1h", "1.5h" or "1d"; else the fallback. */
  minutes(dotted: string, fallback: number): number {
    return parseMinutes(this.get(dotted)) ?? fallback
  }

  list(dotted: string): string[] {
    return asList(this.get(dotted))
  }

  checks(): LocalCheck[] {
    const raw = this.get("checks")
    if (raw === undefined || raw === null) return []
    if (!Array.isArray(raw)) throw new ConfigError("config.yaml: checks must be a list")
    return raw.map((c, i) => {
      if (!isMap(c) || !c.id || !c.run) throw new ConfigError(`config.yaml: checks[${i}] needs id and run`)
      return {
        id: String(c.id),
        run: String(c.run),
        fix: String(c.fix ?? ""),
        optional: c.optional === true,
        online: c.online === true,
      }
    })
  }

  /** `migrations:`, in order. A malformed list throws ConfigError (doctor reports it; hooks skip them). */
  migrations(): Migration[] {
    const raw = this.get("migrations")
    if (raw === undefined || raw === null) return []
    if (!Array.isArray(raw)) throw new ConfigError("config.yaml: migrations must be a list")
    const seen = new Set<string>()
    return raw.map((m, i) => {
      const where = `config.yaml: migrations[${i}]`
      if (!isMap(m)) throw new ConfigError(`${where} must be a mapping with id, run and why`)
      const text = (k: string) => (m[k] === undefined || m[k] === null ? "" : String(m[k]).trim())
      const id = text("id")
      if (!id || !text("run") || !text("why")) throw new ConfigError(`${where} needs id, run and why`)
      if (!MIGRATION_ID.test(id))
        throw new ConfigError(`${where}: id ${id} must be lowercase letters, digits, dots and dashes`)
      if (seen.has(id)) throw new ConfigError(`${where}: id ${id} is used twice`)
      seen.add(id)
      const unknown = Object.keys(m).filter((k) => !MIGRATION_KEYS.has(k))
      if (unknown.length) throw new ConfigError(`${where} has unknown keys: ${unknown.toSorted().join(", ")}`)
      const timeout = m.timeout === undefined || m.timeout === null ? MIGRATION_TIMEOUT : Number(m.timeout)
      if (!Number.isFinite(timeout) || timeout <= 0)
        throw new ConfigError(`${where}: timeout is a number of seconds above 0`)
      return { id, run: text("run"), why: text("why").split("\n")[0] ?? "", timeout }
    })
  }

  private parseRepos(data: YamlMap): Repo[] {
    const entries = data.repos ?? {}
    if (!isMap(entries)) throw new ConfigError("repos.yaml: `repos` must be a mapping of name to settings")
    const repos: Repo[] = []
    for (const [name, spec] of Object.entries(entries)) {
      if (!isMap(spec))
        throw new ConfigError(`repos.yaml: ${name} must be a mapping with path or url, and about`)
      const hasPath = Boolean(spec.path)
      const hasUrl = Boolean(spec.url)
      if (hasPath === hasUrl) throw new ConfigError(`repos.yaml: ${name} needs exactly one of path or url`)
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name))
        throw new ConfigError(`repos.yaml: ${name}: a name is letters, digits, dots, dashes and underscores`)
      const urlOnly = Object.keys(spec).filter((k) => URL_KEYS.has(k))
      if (hasPath && urlOnly.length)
        throw new ConfigError(`repos.yaml: ${name}: ${urlOnly.join(", ")} only apply to url: repos`)
      const unknown = Object.keys(spec).filter((k) => !REPO_KEYS.has(k) && !URL_KEYS.has(k))
      if (unknown.length)
        throw new ConfigError(`repos.yaml: ${name} has unknown keys: ${unknown.toSorted().join(", ")}`)
      const text = (k: string) =>
        spec[k] === undefined || spec[k] === null ? null : String(spec[k]).trim() || null
      if (hasUrl) checkRepoUrl(name, String(spec.url))
      const clone = text("clone") ?? "auto"
      if (clone !== "auto" && clone !== "on-request")
        throw new ConfigError(`repos.yaml: ${name}: clone must be auto or on-request`)
      const codegenOn = text("codegen_on") ?? "new"
      if (codegenOn !== "new" && codegenOn !== "demand")
        throw new ConfigError(`repos.yaml: ${name}: codegen_on must be new or demand`)
      const localFiles = asList(spec.local_files)
      for (const f of localFiles)
        if (f.startsWith("/") || f.split(/[\\/]/).includes(".."))
          throw new ConfigError(`repos.yaml: ${name}: local_files are paths inside the repo, not ${f}`)
      repos.push({
        name,
        about: String(spec.about ?? "").trim(),
        path: hasPath ? paths.expand(String(spec.path), this.root) : null,
        url: hasUrl ? String(spec.url) : null,
        protect: asList(spec.protect),
        kind: hasPath ? "path" : "url",
        standing: spec.standing !== false,
        defaultBranch: text("default_branch"),
        install: text("install"),
        codegen: text("codegen"),
        identity: text("identity"),
        prRef: text("pr_ref"),
        clone,
        sizeHint: text("size_hint"),
        localFiles,
        exclude: asList(spec.exclude),
        codegenOn,
      })
    }
    return repos
  }

  /**
   * The repo a path belongs to, and the folder its patterns are relative to: a path repo's folder, or the
   * worktree (wt/<repo>/<slug>) of a url repo.
   */
  repoAt(target: string): { repo: Repo; base: string } | null {
    const path = this.repoFor(target)
    if (path?.path) return { repo: path, base: path.path }
    const wt = join(this.root, "wt")
    if (!paths.isWithin(target, wt)) return null
    const [name, slug] = paths.relPosix(target, wt).split("/")
    const repo = this.repos.find((r) => r.kind === "url" && r.name === name)
    return repo && slug ? { repo, base: join(wt, name as string, slug) } : null
  }

  /** The path repo that contains target (deepest match), or null. */
  repoFor(target: string): Repo | null {
    let best: Repo | null = null
    for (const r of this.repos) {
      if (
        r.path !== null &&
        paths.isWithin(target, r.path) &&
        (!best || r.path.length > (best.path ?? "").length)
      )
        best = r
    }
    return best
  }
}

const DURATION = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hours?|d|days?)?$/i

/** Minutes in a duration (a number of minutes, or "45m", "1h", "1d"); null when it is not one, or not above 0. */
export function parseMinutes(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null
  if (typeof v !== "string") return null
  const m = DURATION.exec(v.trim())
  if (!m) return null
  const n = Number(m[1])
  const unit = (m[2] ?? "m").toLowerCase()[0]
  const total = unit === "h" ? n * 60 : unit === "d" ? n * 1440 : n
  return total > 0 ? total : null
}

export const OPS_HEADER =
  "# Written by `wh ops new`. mode: solo or team; records: branch (records on their own branch, decision 0011).\n"

export function writeOpsYaml(root: string, meta: Record<string, unknown>) {
  writeFileSync(join(root, "ops.yaml"), OPS_HEADER + stringify(meta))
}

/** Ops, or null when the config does not load (hooks must keep working). */
export function tryOps(root: string): Ops | null {
  try {
    return new Ops(root)
  } catch {
    return null
  }
}
