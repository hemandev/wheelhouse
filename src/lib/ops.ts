// The kernel as files: create an ops repo from the template, and see how it differs from what was installed.
//
// kernel.yaml (template only) says which files are the kernel:
//   managed   the template owns them; a local edit is drift, and upgrades merge it
//   blocked   managed, except the regions between `<!-- wheelhouse:begin NAME -->` and `<!-- wheelhouse:end NAME -->`;
//             for a JSON file, managed are only the top-level keys the template's copy has (ops.lock lists them in
//             `keys`), and every other key is yours (e.g. .claude/settings.json: the kernel owns `hooks`)
//   seeded    written once from seed/, then yours; never overwritten. `{mode}` in a seed path is solo or team.
// ops.lock (every ops repo, JSON) records each installed file with its kind and hash.

import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { writeOpsYaml } from "./config.ts"
import type { Mode } from "./config.ts"
import * as git from "./git.ts"
import { matchAny, match } from "./globs.ts"
import { isWithin } from "./paths.ts"
import { YamlError, asList, isMap, parseMap } from "./yaml.ts"

export const BLOCK = /(<!-- wheelhouse:begin ([\w-]+) -->\n)([\s\S]*?)(<!-- wheelhouse:end \2 -->)/g

export class OpsError extends Error {
  override name = "OpsError"
}

export type FileKind = "managed" | "blocked" | "seeded"

export interface Manifest {
  name: string
  version: string
  managed: string[]
  blocked: string[]
  seeded: Record<string, string>
  exclude: string[]
}

export interface LockEntry {
  kind: FileKind
  sha256: string
  /** A blocked JSON file: the top-level keys the kernel owns. */
  keys?: string[]
}

export interface Lock {
  lock: 1
  template: Record<string, string>
  files: Record<string, LockEntry>
}

function normalized(data: Uint8Array): Uint8Array {
  let crlf = false
  for (let i = 0; i < data.length - 1; i++)
    if (data[i] === 13 && data[i + 1] === 10) {
      crlf = true
      break
    }
  if (!crlf) return data
  const out = new Uint8Array(data.length)
  let j = 0
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 13 && data[i + 1] === 10) continue
    out[j++] = data[i] ?? 0
  }
  return out.slice(0, j)
}

/** A JSON object, or null when the text is not one. */
export function jsonObject(data: Uint8Array | string): Record<string, unknown> | null {
  const text = typeof data === "string" ? data : new TextDecoder().decode(data)
  if (!text.trimStart().startsWith("{")) return null
  try {
    const v = JSON.parse(text)
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The kernel's keys of a blocked JSON file (all of the template's copy), or undefined for any other file. */
export function jsonKeys(data: Uint8Array): string[] | undefined {
  const obj = jsonObject(data)
  return obj ? Object.keys(obj) : undefined
}

/**
 * The hash that tells an edited kernel file. A blocked file leaves out what is yours: its block bodies, or, for a
 * JSON file, every top-level key but `keys` (the kernel's; all keys when not given).
 */
export function bytesHash(data: Uint8Array, kind: FileKind = "managed", keys?: readonly string[]): string {
  let bytes = normalized(data)
  if (kind === "blocked") {
    const obj = jsonObject(bytes)
    const text = obj
      ? JSON.stringify((keys ?? Object.keys(obj)).filter((k) => k in obj).map((k) => [k, obj[k]]))
      : new TextDecoder().decode(bytes).replaceAll(BLOCK, (_m, open, _n, _body, close) => open + close)
    bytes = new TextEncoder().encode(text)
  }
  return createHash("sha256").update(bytes).digest("hex")
}

export function fileHash(path: string, kind: FileKind = "managed", keys?: readonly string[]): string {
  return bytesHash(readFileSync(path), kind, keys)
}

/** The lock entry for a kernel file as the template ships it. */
export function lockEntry(data: Uint8Array, kind: FileKind): LockEntry {
  const keys = kind === "blocked" ? jsonKeys(data) : undefined
  return keys ? { kind, sha256: bytesHash(data, kind, keys), keys } : { kind, sha256: bytesHash(data, kind) }
}

export function parseManifest(text: string): Manifest {
  let data
  try {
    data = parseMap(text, "kernel.yaml")
  } catch (error) {
    throw new OpsError(error instanceof YamlError ? `kernel.yaml: ${error.message}` : String(error))
  }
  for (const key of ["version", "managed"])
    if (!data[key]) throw new OpsError(`kernel.yaml: ${key} is missing`)
  const seeded: Record<string, string> = {}
  if (isMap(data.seeded)) for (const [k, v] of Object.entries(data.seeded)) seeded[k] = String(v)
  return {
    name: String(data.name ?? "wheelhouse"),
    version: String(data.version),
    managed: asList(data.managed),
    blocked: asList(data.blocked),
    seeded,
    exclude: asList(data.exclude),
  }
}

export function loadManifest(templateRoot: string): Manifest {
  const f = join(templateRoot, "kernel.yaml")
  if (!existsSync(f))
    throw new OpsError(`${templateRoot} is not a wheelhouse template checkout (no kernel.yaml)`)
  return parseManifest(readFileSync(f, "utf-8"))
}

/** kernel.yaml patterns are always relative to the template root. */
function anchored(pattern: string, rel: string): boolean {
  return match(`/${pattern.replace(/^\/+/, "")}`, rel)
}

/** {relative path: kind} for the managed and blocked files among relPaths. */
export function selectKernel(manifest: Manifest, relPaths: readonly string[]): Record<string, FileKind> {
  const out: Record<string, FileKind> = {}
  for (const rel of relPaths) {
    if (matchAny(manifest.exclude, rel)) continue
    if (manifest.blocked.includes(rel)) out[rel] = "blocked"
    else if (manifest.managed.some((p) => anchored(p, rel))) out[rel] = "managed"
  }
  return out
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(root, p, out)
    else if (st.isFile()) out.push(relative(root, p).split(sep).join("/"))
  }
  return out
}

export async function candidateFiles(templateRoot: string): Promise<string[]> {
  if (await git.isRepo(templateRoot)) {
    const r = await git.run(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], templateRoot)
    return [...new Set(r.stdout.split("\0").filter(Boolean))].toSorted()
  }
  return walk(templateRoot).toSorted()
}

/** {relative path: kind} for every managed and blocked file present in the template checkout. */
export async function kernelFiles(templateRoot: string, manifest = loadManifest(templateRoot)) {
  const present = (await candidateFiles(templateRoot)).filter((rel) => existsSync(join(templateRoot, rel)))
  return selectKernel(manifest, present)
}

export function seedSource(seed: string, mode: string): string {
  return seed.replaceAll("{mode}", mode)
}

export async function templateIdentity(templateRoot: string): Promise<{ source: string; commit?: string }> {
  let source = resolve(templateRoot)
  let commit: string | undefined
  if (await git.isRepo(templateRoot)) {
    const url = (await git.run(["remote", "get-url", "origin"], templateRoot, { check: false })).stdout.trim()
    source = url || source
    commit = (await git.run(["rev-parse", "HEAD"], templateRoot, { check: false })).stdout.trim() || undefined
  }
  return commit ? { source, commit } : { source }
}

export { OPS_HEADER, writeOpsYaml } from "./config.ts"

/**
 * Link .claude/skills to .agents/skills so Claude Code finds the same skills. Not on Windows, where git would
 * commit a junction's contents as a second copy; false when no link was made.
 */
export function linkClaudeSkills(root: string): boolean {
  const link = join(root, ".claude", "skills")
  if (existsSync(link)) return true
  if (process.platform === "win32") return false
  try {
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(join("..", ".agents", "skills"), link)
    return true
  } catch {
    return false
  }
}

/** Create an ops repo at dest. Returns the files written. */
export async function create(
  templateRoot: string,
  dest: string,
  opts: { mode?: Mode; name?: string } = {},
): Promise<string[]> {
  const tpl = resolve(templateRoot)
  const target = resolve(dest)
  const mode = opts.mode ?? "solo"
  if (isWithin(target, tpl)) throw new OpsError("create the ops repo outside the template checkout")
  if (existsSync(target) && readdirSync(target).some((n) => n !== ".git"))
    throw new OpsError(`${target} is not empty`)
  if (mode !== "solo" && mode !== "team") throw new OpsError("mode must be solo or team")
  const manifest = loadManifest(tpl)
  const files = await kernelFiles(tpl, manifest)
  mkdirSync(target, { recursive: true })
  const lock: Record<string, LockEntry> = {}
  for (const [rel, kind] of Object.entries(files)) {
    const out = join(target, rel)
    mkdirSync(dirname(out), { recursive: true })
    copyFileSync(join(tpl, rel), out)
    lock[rel] = lockEntry(readFileSync(out), kind)
  }
  for (const [rel, seed] of Object.entries(manifest.seeded)) {
    const src = join(tpl, seedSource(seed, mode))
    if (!existsSync(src)) throw new OpsError(`kernel.yaml: seed ${seedSource(seed, mode)} is missing`)
    const out = join(target, rel)
    mkdirSync(dirname(out), { recursive: true })
    copyFileSync(src, out)
    lock[rel] = { kind: "seeded", sha256: fileHash(out) }
  }
  const { source, commit } = await templateIdentity(tpl)
  const template: Record<string, string> = { source, version: manifest.version }
  if (commit) template.commit = commit
  writeOpsYaml(target, { name: opts.name ?? target.split(/[\\/]/).pop(), mode, records: "branch", template })
  writeLock(target, template, lock)
  linkClaudeSkills(target)
  if (!(await git.isRepo(target))) {
    const r = await git.run(["init", "-b", "main"], target, { check: false })
    if (r.code !== 0) await git.run(["init"], target)
  }
  // Records live on their own branch, mounted at records/ (decision 0011).
  const { mount } = await import("./sharing.ts")
  await mount(target, { fetch: false })
  const { ensure } = await import("./githooks.ts")
  await ensure(target)
  return [...Object.keys(lock).toSorted(), "ops.yaml", "ops.lock"]
}

export function writeLock(root: string, template: Record<string, string>, files: Record<string, LockEntry>) {
  const sorted = Object.fromEntries(Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : 1)))
  writeFileSync(join(root, "ops.lock"), `${JSON.stringify({ lock: 1, template, files: sorted }, null, 2)}\n`)
}

export function readLock(root: string): Lock {
  const f = join(root, "ops.lock")
  if (!existsSync(f)) throw new OpsError("no ops.lock: this is not an ops repo made by `wh ops new`")
  let data
  try {
    data = JSON.parse(readFileSync(f, "utf-8"))
  } catch (error) {
    throw new OpsError(`ops.lock does not parse: ${(error as Error).message}`)
  }
  if (data.lock !== 1 || !isMap(data.files)) throw new OpsError("ops.lock: unknown format")
  return data as Lock
}

export type DriftState = "ok" | "modified" | "missing" | "yours"

export interface DriftItem {
  path: string
  kind: FileKind
  state: DriftState
}

export function drift(root: string): DriftItem[] {
  const data = readLock(root)
  return Object.entries(data.files).map(([path, entry]) => {
    const kind = entry.kind ?? "managed"
    const p = join(root, path)
    let state: DriftState
    if (!existsSync(p)) state = "missing"
    else if (kind === "seeded") state = "yours"
    else state = fileHash(p, kind, entry.keys) === entry.sha256 ? "ok" : "modified"
    return { path, kind, state }
  })
}

/** new with each named block's body taken from local, where local has that block. */
export function carryBlocks(local: Uint8Array, next: Uint8Array): Uint8Array {
  const bodies = new Map<string, string>()
  for (const m of new TextDecoder().decode(normalized(local)).matchAll(BLOCK))
    bodies.set(m[2] ?? "", m[3] ?? "")
  const text = new TextDecoder()
    .decode(normalized(next))
    .replaceAll(BLOCK, (_m, open, name, body, close) => open + (bodies.get(name) ?? body) + close)
  return new TextEncoder().encode(text)
}

/** A blocked JSON file: next's keys (the kernel's), plus every key of local's that was never the kernel's. */
export function carryJson(local: Uint8Array, next: Uint8Array, oldKeys: readonly string[] = []): Uint8Array {
  const mine = jsonObject(normalized(local))
  const theirs = jsonObject(normalized(next))
  if (!mine || !theirs) return next
  const out: Record<string, unknown> = { ...theirs }
  for (const [k, v] of Object.entries(mine)) if (!(k in theirs) && !oldKeys.includes(k)) out[k] = v
  return new TextEncoder().encode(`${JSON.stringify(out, null, 2)}\n`)
}

/** Replace the body of one named block. Returns true if the file changed. */
export function setBlock(path: string, name: string, content: string): boolean {
  const text = readFileSync(path, "utf-8").replaceAll("\r\n", "\n")
  let found = false
  const next = text.replaceAll(BLOCK, (m, open, n, _body, close) => {
    if (n !== name) return m
    found = true
    return `${open}${content.replace(/\n+$/, "")}\n${close}`
  })
  if (!found) throw new OpsError(`${path.split(/[\\/]/).pop()} has no block named ${name}`)
  if (next === text) return false
  writeFileSync(path, next)
  return true
}
