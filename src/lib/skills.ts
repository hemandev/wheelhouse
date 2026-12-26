// Skills: where they are, whether they are healthy, and the registry of skills that come from outside.
//
// skills.yaml (yours) lists skills installed from elsewhere:
//   from: git       url, path (folder in that repo), ref (branch, tag or commit), license (file to copy along)
//   from: command   run (prints a SKILL.md, e.g. `acme skill`), requires (e.g. [bin:acme])
//   optional: true  a missing requirement is a warning, not a failure
// skills.lock (generated, JSON) pins what was installed: the commit or the output's hash, and a hash of the files.
//
// A skill can describe what it needs in its front matter, under metadata.wheelhouse:
//   provides: telemetry                 a capability (MANUAL.md lists tools by capability)
//   requires: [bin:kusto, mcp:browse, config:telemetry.cluster, env:TOKEN_FILE]
//   check: kusto --version              a read-only command doctor runs

import { createHash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, relative, sep } from "node:path"
import { tryOps } from "./config.ts"
import type { Ops } from "./config.ts"
import * as creds from "./creds.ts"
import * as mcp from "./mcp.ts"
import { bareCache, lsTree, revParse, show } from "./upgrade.ts"
import { which, withBunOnPath } from "./paths.ts"
import { asList, isMap, parseMap, splitFrontMatter } from "./yaml.ts"
import type { YamlMap } from "./yaml.ts"

export class SkillError extends Error {
  override name = "SkillError"
}

export interface SkillMeta {
  provides: string[]
  requires: string[]
  check: string | null
}

export interface Skill {
  name: string
  dir: string
  scope: string
  description: string
  problems: string[]
  meta: SkillMeta
  source: "kernel" | "registry" | "local" | "user" | "repo"
}

export function parseSkill(dir: string): {
  name: string
  description: string
  problems: string[]
  meta: SkillMeta
} {
  const problems: string[] = []
  const meta: SkillMeta = { provides: [], requires: [], check: null }
  const folder = dir.split(/[\\/]/).pop() ?? ""
  let fm: YamlMap = {}
  try {
    fm = splitFrontMatter(readFileSync(join(dir, "SKILL.md"), "utf-8")).meta
  } catch (error) {
    problems.push(`SKILL.md front matter: ${(error as Error).message}`)
  }
  const name = String(fm.name ?? folder)
  const description = String(fm.description ?? "").trim()
  if (!fm.name) problems.push("no name in front matter")
  else if (name !== folder) problems.push(`name ${name} does not match its folder ${folder}`)
  if (!description) problems.push("no description: the agent cannot tell when to use it")
  const wh = isMap(fm.metadata) && isMap(fm.metadata.wheelhouse) ? fm.metadata.wheelhouse : null
  if (wh) {
    meta.provides = asList(wh.provides)
    meta.requires = asList(wh.requires)
    meta.check = wh.check ? String(wh.check) : null
  }
  return { name, description, problems, meta }
}

export interface Location {
  dir: string
  scope: string
  kind: "ops" | "user" | "repo"
}

function real(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

export function locations(root: string, cfg: Ops | null = tryOps(root)): Location[] {
  const home = homedir()
  const raw: Location[] = [
    { dir: join(root, ".agents", "skills"), scope: "ops", kind: "ops" },
    { dir: join(root, ".claude", "skills"), scope: "ops", kind: "ops" },
    { dir: join(home, ".agents", "skills"), scope: "user", kind: "user" },
    { dir: join(home, ".claude", "skills"), scope: "user", kind: "user" },
    {
      dir: join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "skills"),
      scope: "user",
      kind: "user",
    },
  ]
  for (const r of cfg?.repos ?? [])
    if (r.path)
      raw.push(
        { dir: join(r.path, ".agents", "skills"), scope: `repo:${r.name}`, kind: "repo" },
        { dir: join(r.path, ".claude", "skills"), scope: `repo:${r.name}`, kind: "repo" },
      )
  const seen = new Set<string>()
  return raw.filter((l) => {
    if (!existsSync(l.dir)) return false
    const key = real(l.dir)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function kernelSkillNames(root: string): Set<string> {
  const out = new Set<string>()
  try {
    const files = JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files ?? {}
    for (const k of Object.keys(files)) {
      const m = /^\.agents\/skills\/([^/]+)\/SKILL\.md$/.exec(k)
      if (m?.[1]) out.add(m[1])
    }
  } catch {
    // template checkout: every skill in .agents/skills ships with the kernel
  }
  return out
}

export function discover(root: string, cfg: Ops | null = tryOps(root)): Skill[] {
  const kernel = kernelSkillNames(root)
  const registry = new Set(Object.keys(readRegistry(root)))
  const out: Skill[] = []
  for (const loc of locations(root, cfg)) {
    for (const entry of readdirSync(loc.dir).toSorted()) {
      const dir = join(loc.dir, entry)
      if (!existsSync(join(dir, "SKILL.md"))) continue
      const parsed = parseSkill(dir)
      let source: Skill["source"] = loc.kind === "user" ? "user" : loc.kind === "repo" ? "repo" : "local"
      if (loc.kind === "ops")
        source = kernel.has(entry) ? "kernel" : registry.has(entry) ? "registry" : "local"
      out.push({ ...parsed, dir, scope: loc.scope, source })
    }
  }
  return out
}

export interface Duplicate {
  name: string
  scopes: string[]
  /** Every copy has the same content (SOURCE.md and LICENSE aside). */
  identical: boolean
  /** The user-level copies, which are the ones to remove when an ops-repo copy exists. */
  userDirs: string[]
}

/** The same skill name in the ops repo and at user level (or twice at user level): it loads twice or shadows. */
export function duplicates(skills: Skill[]): Duplicate[] {
  const byName = new Map<string, Skill[]>()
  for (const s of skills)
    if (!s.scope.startsWith("repo:")) byName.set(s.name, [...(byName.get(s.name) ?? []), s])
  return [...byName]
    .filter(([, list]) => list.length > 1)
    .map(([name, list]) => ({
      name,
      scopes: list.map((s) => `${s.scope} (${s.dir})`),
      identical: new Set(list.map((s) => contentHash(s.dir))).size === 1,
      userDirs: list.filter((s) => s.scope === "user").map((s) => s.dir),
    }))
}

export interface Requirement {
  req: string
  ok: boolean
}

export function checkRequirements(
  root: string,
  reqs: string[],
  cfg: Ops | null = tryOps(root),
): Requirement[] {
  let servers: Set<string> | null = null
  return reqs.map((req) => {
    const [kind, ...rest] = req.split(":")
    const what = rest.join(":")
    let ok = false
    if (kind === "bin") ok = which(what) !== null
    else if (kind === "env") ok = Boolean(process.env[what])
    else if (kind === "secret") ok = creds.check(what).ok
    else if (kind === "config") ok = cfg?.get(what) !== undefined && cfg?.get(what) !== null
    else if (kind === "file") ok = existsSync(join(root, what))
    else if (kind === "mcp") {
      servers ??= mcp.names(root)
      ok = servers.has(what.toLowerCase())
    }
    return { req, ok }
  })
}

// ---- registry ---------------------------------------------------------------------------------------------

export interface RegistryEntry {
  from: "git" | "command"
  url?: string
  path?: string
  ref?: string
  license?: string
  run?: string
  requires: string[]
  optional: boolean
}

export function readRegistry(root: string): Record<string, RegistryEntry> {
  const f = join(root, "skills.yaml")
  if (!existsSync(f)) return {}
  const data = parseMap(readFileSync(f, "utf-8"), "skills.yaml")
  const skills = data.skills ?? {}
  if (!isMap(skills)) throw new SkillError("skills.yaml: `skills` must be a mapping of name to source")
  const out: Record<string, RegistryEntry> = {}
  for (const [name, spec] of Object.entries(skills)) {
    if (!isMap(spec)) throw new SkillError(`skills.yaml: ${name} must be a mapping`)
    const from = spec.from
    if (from !== "git" && from !== "command")
      throw new SkillError(`skills.yaml: ${name}: from must be git or command`)
    if (from === "git" && (!spec.url || !spec.path))
      throw new SkillError(`skills.yaml: ${name}: git needs url and path`)
    if (from === "command" && !spec.run) throw new SkillError(`skills.yaml: ${name}: command needs run`)
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
      throw new SkillError(`skills.yaml: ${name}: lowercase letters, digits, dashes`)
    out[name] = {
      from,
      url: spec.url ? String(spec.url) : undefined,
      path: spec.path ? String(spec.path).replaceAll(/^\/+|\/+$/g, "") : undefined,
      ref: spec.ref ? String(spec.ref) : undefined,
      license: spec.license ? String(spec.license) : undefined,
      run: spec.run ? String(spec.run) : undefined,
      requires: asList(spec.requires),
      optional: spec.optional === true,
    }
  }
  return out
}

/** Default skills the user chose not to install (`declined:` in skills.yaml); upgrades and doctor stay quiet about them. */
export function readDeclined(root: string): string[] {
  const f = join(root, "skills.yaml")
  if (!existsSync(f)) return []
  try {
    return asList(parseMap(readFileSync(f, "utf-8"), "skills.yaml").declined)
  } catch {
    return []
  }
}

export function readRegistrySafe(root: string): Record<string, RegistryEntry> {
  try {
    return readRegistry(root)
  } catch {
    return {}
  }
}

export interface LockedSkill {
  from: string
  url?: string
  path?: string
  ref?: string
  run?: string
  commit?: string
  output?: string
  files: string
}

export function readSkillLock(root: string): Record<string, LockedSkill> {
  try {
    return JSON.parse(readFileSync(join(root, "skills.lock"), "utf-8")).skills ?? {}
  } catch {
    return {}
  }
}

function writeSkillLock(root: string, skills: Record<string, LockedSkill>) {
  const sorted = Object.fromEntries(Object.entries(skills).toSorted(([a], [b]) => (a < b ? -1 : 1)))
  writeFileSync(join(root, "skills.lock"), `${JSON.stringify({ lock: 1, skills: sorted }, null, 2)}\n`)
}

function listFiles(dir: string, base = dir, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = lstatSync(p)
    if (st.isDirectory()) listFiles(p, base, out)
    else if (st.isFile()) out.push(relative(base, p).split(sep).join("/"))
  }
  return out
}

/** A hash of every file in a skill folder, line endings normalised. */
export function dirHash(dir: string, skip: string[] = []): string {
  const h = createHash("sha256")
  if (!existsSync(dir)) return ""
  for (const rel of listFiles(dir).toSorted()) {
    if (skip.includes(rel)) continue
    h.update(rel)
    h.update("\0")
    h.update(readFileSync(join(dir, rel), "utf-8").replaceAll("\r\n", "\n"))
    h.update("\0")
  }
  return h.digest("hex")
}

/** A skill's content wherever it came from: what `wh skills sync` adds (SOURCE.md, LICENSE) left out. */
export function contentHash(dir: string): string {
  return dirHash(dir, ["SOURCE.md", "LICENSE"])
}

export type SkillState = "ok" | "missing" | "edited" | "changed" | "skipped"

export interface RegistryStatus {
  name: string
  entry: RegistryEntry
  locked: LockedSkill | null
  state: SkillState
  detail: string
}

/** Offline status of every registry entry. */
export function registryStatus(root: string): RegistryStatus[] {
  const reg = readRegistry(root)
  const lock = readSkillLock(root)
  return Object.entries(reg).map(([name, entry]) => {
    const locked = lock[name] ?? null
    const dir = join(root, ".agents", "skills", name)
    const missingReq = entry.requires.filter((r) => r.startsWith("bin:") && !which(r.slice(4)))
    let state: SkillState = "ok"
    let detail = ""
    if (!existsSync(join(dir, "SKILL.md"))) {
      state = missingReq.length ? "skipped" : "missing"
      detail = missingReq.length ? `needs ${missingReq.join(", ")}` : "not installed: wh skills sync"
    } else if (!locked) {
      state = "missing"
      detail = "installed but not in skills.lock: wh skills sync"
    } else if (
      locked.url !== entry.url ||
      locked.path !== entry.path ||
      locked.ref !== entry.ref ||
      locked.run !== entry.run
    ) {
      state = "changed"
      detail = "skills.yaml changed since it was installed: wh skills sync"
    } else if (dirHash(dir) !== locked.files) {
      state = "edited"
      detail = "edited locally; sync would overwrite it (--force)"
    }
    return { name, entry, locked, state, detail }
  })
}

/**
 * One shell line (`sh -c`, `cmd /c` on Windows), killed past its timeout (`timedOut`). `env` adds to this
 * process's environment; PATH always has the running bun's folder (`withBunOnPath`), so `bun ...` works from a
 * hook whose harness gave a PATH without it. `group` kills everything the line started at the timeout, so a
 * child cannot keep it running (or its output open) past the limit: a process group of its own on POSIX, the
 * process tree (`taskkill /T /F`) on Windows, where killing `cmd` alone leaves its children holding the pipes.
 */
async function runCommand(
  cmd: string,
  cwd: string,
  timeoutMs = 30_000,
  opts: { env?: Record<string, string>; group?: boolean } = {},
): Promise<{ code: number; out: string; err: string; timedOut: boolean }> {
  const win = process.platform === "win32"
  const argv = win ? ["cmd", "/d", "/s", "/c", cmd] : ["sh", "-c", cmd]
  const group = opts.group === true && !win
  const proc = Bun.spawn(argv, {
    cwd,
    env: withBunOnPath({ ...process.env, ...opts.env }),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
    ...(group ? { detached: true } : {}),
  })
  const tree = opts.group === true && win
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (group) process.kill(-proc.pid, signal)
      else if (tree)
        Bun.spawnSync(["taskkill", "/pid", String(proc.pid), "/T", "/F"], {
          stdout: "ignore",
          stderr: "ignore",
          windowsHide: true,
        })
      else proc.kill(signal)
    } catch {
      // already gone
    }
  }
  let timedOut = false
  let hard: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    timedOut = true
    kill("SIGTERM")
    hard = setTimeout(() => kill("SIGKILL"), 2000)
  }, timeoutMs)
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  clearTimeout(hard)
  return { code, out, err, timedOut }
}

export { runCommand }

export interface SyncResult {
  name: string
  action: "installed" | "updated" | "unchanged" | "skipped" | "failed"
  detail: string
}

/** Install registry skills as locked (or newest, with update). Never overwrites a local edit unless forced. */
export async function sync(
  root: string,
  opts: { names?: string[]; update?: boolean; force?: boolean } = {},
): Promise<SyncResult[]> {
  const reg = readRegistry(root)
  const lock = readSkillLock(root)
  const results: SyncResult[] = []
  const wanted = opts.names?.length ? opts.names : Object.keys(reg)
  for (const name of wanted) {
    const entry = reg[name]
    if (!entry) {
      results.push({ name, action: "failed", detail: "not in skills.yaml" })
      continue
    }
    const dir = join(root, ".agents", "skills", name)
    const locked = lock[name]
    if (locked && existsSync(dir) && dirHash(dir) !== locked.files && !opts.force) {
      results.push({ name, action: "skipped", detail: "edited locally; pass --force to replace it" })
      continue
    }
    try {
      const before = existsSync(dir) ? dirHash(dir) : ""
      const next =
        entry.from === "git"
          ? await syncGit(root, name, entry, locked, opts.update ?? false)
          : await syncCommand(root, name, entry)
      if (!next) {
        const missing = entry.requires.filter((r) => r.startsWith("bin:") && !which(r.slice(4)))
        results.push({
          name,
          action: "skipped",
          detail: `needs ${missing.join(", ")}${entry.optional ? " (optional)" : ""}`,
        })
        continue
      }
      lock[name] = next
      results.push({
        name,
        action: !before ? "installed" : before === next.files ? "unchanged" : "updated",
        detail: next.commit?.slice(0, 10) ?? "",
      })
    } catch (error) {
      results.push({ name, action: "failed", detail: (error as Error).message.slice(0, 200) })
    }
  }
  writeSkillLock(root, lock)
  return results
}

function replaceDir(dir: string, files: Map<string, Uint8Array>) {
  rmSync(dir, { recursive: true, force: true })
  for (const [rel, data] of files) {
    const p = join(dir, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, data)
  }
}

async function syncGit(
  root: string,
  name: string,
  e: RegistryEntry,
  locked: LockedSkill | undefined,
  update: boolean,
): Promise<LockedSkill> {
  const url = e.url as string
  const path = e.path as string
  const cache = await bareCache(url, "skill-sources")
  const pinned =
    !update && locked?.commit && locked.url === url && locked.path === path && locked.ref === e.ref
      ? locked.commit
      : null
  const commit = (pinned && (await revParse(cache, pinned))) || (await revParse(cache, e.ref ?? "HEAD"))
  if (!commit) throw new SkillError(`${e.ref ?? "HEAD"} not found in ${url}`)
  const listed = await lsTree(cache, commit, path)
  if (!listed.some((f) => f === `${path}/SKILL.md`))
    throw new SkillError(`${path}/SKILL.md not found at ${commit.slice(0, 10)}`)
  const files = new Map<string, Uint8Array>()
  for (const f of listed) files.set(f.slice(path.length + 1), await show(cache, commit, f))
  if (e.license) files.set("LICENSE", await show(cache, commit, e.license))
  files.set(
    "SOURCE.md",
    new TextEncoder().encode(
      `Installed by \`wh skills sync\` from ${url} (${path}) at ${commit}.\n` +
        "Do not edit here: change skills.yaml, or copy it into a skill of your own under another name.\n",
    ),
  )
  const dir = join(root, ".agents", "skills", name)
  replaceDir(dir, files)
  return { from: "git", url, path, ref: e.ref, commit, files: dirHash(dir) }
}

async function syncCommand(root: string, name: string, e: RegistryEntry): Promise<LockedSkill | null> {
  const missing = e.requires.filter((r) => r.startsWith("bin:") && !which(r.slice(4)))
  if (missing.length) return null
  const r = await runCommand(e.run as string, root)
  if (r.code !== 0) throw new SkillError(`\`${e.run}\` exited ${r.code}: ${r.err.trim().slice(0, 160)}`)
  if (!r.out.trimStart().startsWith("---"))
    throw new SkillError(`\`${e.run}\` did not print a SKILL.md (no front matter)`)
  const files = new Map<string, Uint8Array>([
    ["SKILL.md", new TextEncoder().encode(r.out.endsWith("\n") ? r.out : `${r.out}\n`)],
    [
      "SOURCE.md",
      new TextEncoder().encode(
        `Generated by \`wh skills sync\` from the output of \`${e.run}\`. Do not edit here.\n`,
      ),
    ],
  ])
  const dir = join(root, ".agents", "skills", name)
  replaceDir(dir, files)
  return {
    from: "command",
    run: e.run,
    output: createHash("sha256").update(r.out).digest("hex").slice(0, 16),
    files: dirHash(dir),
  }
}

/** Online: which registry skills have a newer upstream (git) or different output (command). */
export async function outdated(root: string): Promise<{ name: string; detail: string }[]> {
  const out: { name: string; detail: string }[] = []
  const lock = readSkillLock(root)
  for (const [name, e] of Object.entries(readRegistry(root))) {
    const locked = lock[name]
    if (!locked) continue
    try {
      if (e.from === "git") {
        const cache = await bareCache(e.url as string, "skill-sources")
        const head = await revParse(cache, e.ref ?? "HEAD")
        if (head && head !== locked.commit)
          out.push({ name, detail: `${locked.commit?.slice(0, 8)} → ${head.slice(0, 8)}` })
      } else if (e.requires.every((r) => !r.startsWith("bin:") || which(r.slice(4)))) {
        const r = await runCommand(e.run as string, root)
        const h = createHash("sha256").update(r.out).digest("hex").slice(0, 16)
        if (r.code === 0 && h !== locked.output)
          out.push({ name, detail: `\`${e.run}\` prints a newer version` })
      }
    } catch {
      // offline or the source moved: doctor reports it elsewhere
    }
  }
  return out
}

export function exists(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
