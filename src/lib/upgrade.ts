// wh ops upgrade: bring the kernel in an ops repo up to a newer template commit.
//
// The template is cloned bare into the per-user state folder and read at two commits: the one ops.lock was made
// from (the base) and the target. For each kernel file:
//
//   untouched here, changed upstream     replaced (a blocked file keeps your blocks)
//   edited here, unchanged upstream      kept as you have it
//   edited here and upstream             merged (git merge-file); conflicts are left marked in the file
//   new upstream                         added (a same-named local file is kept; the new one goes to <name>.upstream)
//   removed upstream                     removed if untouched here, otherwise kept and reported
//   seeded (yours)                       never touched; a seed new in this version is written once
//
// Nothing is committed: the upgrade is a diff in the ops repo to review and commit.
//
// Without --ref the target is the newest release (the highest vX.Y.Z tag), or HEAD when the template has no
// tags. It also reports what's new (the CHANGELOG sections since the installed version) and default skills
// the template's skills.yaml gained that yours lacks (never added for you), saved for doctor in
// .cache/upgrade.json.

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Ops } from "./config.ts"
import * as git from "./git.ts"
import * as ops from "./ops.ts"
import { cacheDir, stateDir } from "./paths.ts"
import { asList, isMap, parseMap } from "./yaml.ts"
import type { Yaml } from "./yaml.ts"

export interface Change {
  path: string
  action: "add" | "update" | "merge" | "conflict" | "keep" | "remove" | "kept-removed" | "seed"
  detail: string
}

export interface Release {
  tag: string
  version: string
}

const RELEASE_TAG = /^v(\d+\.\d+\.\d+)$/

/** The highest vX.Y.Z tag among these names (pre-releases ignored), or null. */
export function latestRelease(tags: string[]): Release | null {
  let best: Release | null = null
  for (const raw of tags) {
    const tag = raw.trim()
    const version = RELEASE_TAG.exec(tag)?.[1]
    if (version && (!best || Bun.semver.order(version, best.version) > 0)) best = { tag, version }
  }
  return best
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** -1, 0 or 1; null when either is not a version. */
export function compareVersions(a: string, b: string): number | null {
  return VERSION.test(a) && VERSION.test(b) ? Bun.semver.order(a, b) : null
}

/** The CHANGELOG sections newer than `from` (Unreleased included), skipping empty ones. */
export function whatsNew(changelog: string, from: string): string {
  const out: string[] = []
  let section: string[] | null = null
  const flush = () => {
    if (section && section.slice(1).some((l) => l.trim())) out.push(section.join("\n").trimEnd())
  }
  for (const line of changelog.replaceAll("\r\n", "\n").split("\n")) {
    const heading = /^## (\S+)/.exec(line)
    if (heading) {
      flush()
      const cmp = compareVersions(heading[1] ?? "", from)
      if (cmp !== null && cmp <= 0) return out.join("\n\n")
      section = [line]
    } else section?.push(line)
  }
  flush()
  return out.join("\n\n")
}

export interface UpgradeNotes {
  at: string
  from: { version: string; commit: string }
  to: { version: string; commit: string }
  /** Default skills new in the template's skills.yaml that yours lacks: name to its entry. */
  newSkills: Record<string, Yaml>
}

export function notesFile(root: string) {
  return join(cacheDir(root), "upgrade.json")
}

export function readNotes(root: string): UpgradeNotes | null {
  try {
    return JSON.parse(readFileSync(notesFile(root), "utf-8")) as UpgradeNotes
  } catch {
    return null
  }
}

function skillEntries(text: string | null): Record<string, Yaml> {
  if (text === null) return {}
  try {
    const skills = parseMap(text, "skills.yaml").skills
    return isMap(skills) ? skills : {}
  } catch {
    return {}
  }
}

/** `declined:` in skills.yaml: default skills the user does not want. */
function declinedSkills(text: string | null): string[] {
  if (text === null) return []
  try {
    return asList(parseMap(text, "skills.yaml").declined)
  } catch {
    return []
  }
}

/** skills.yaml as YAML lines, for pasting under `skills:`. */
export function skillsSnippet(entries: Record<string, Yaml>): string {
  return Bun.YAML.stringify({ skills: entries }, null, 2).trimEnd()
}

/** A bare clone of a git source, fetched fresh. */
export async function bareCache(source: string, folder = "templates"): Promise<string> {
  const key = createHash("sha256").update(source).digest("hex").slice(0, 16)
  const d = join(stateDir(), folder, `${key}.git`)
  if (!existsSync(d)) {
    mkdirSync(dirname(d), { recursive: true })
    await git.remote(["clone", "--bare", "--quiet", source, d], dirname(d), source, { timeoutMs: 600_000 })
  } else
    await git.remote(
      ["fetch", "--quiet", "--prune", "--tags", "origin", "+refs/heads/*:refs/heads/*"],
      d,
      source,
      {
        timeoutMs: 600_000,
      },
    )
  return d
}

export async function revParse(cache: string, ref: string): Promise<string | null> {
  const r = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cache, { check: false })
  return r.code === 0 ? r.stdout.trim() : null
}

export async function show(cache: string, rev: string, rel: string): Promise<Uint8Array> {
  const r = await git.runBytes(["show", `${rev}:${rel}`], cache)
  if (r.code !== 0)
    throw new ops.OpsError(`cannot read ${rel} at ${rev.slice(0, 8)}: ${r.stderr.trim().slice(0, 200)}`)
  return r.stdout
}

export async function lsTree(cache: string, rev: string, path?: string): Promise<string[]> {
  const args = ["ls-tree", "-r", "-z", "--name-only", rev]
  if (path) args.push("--", path)
  const r = await git.run(args, cache)
  return r.stdout.split("\0").filter(Boolean)
}

const LF = (b: Uint8Array) => new TextEncoder().encode(new TextDecoder().decode(b).replaceAll("\r\n", "\n"))

/** The merged bytes and the number of conflicts. */
export async function merge3(local: Uint8Array, base: Uint8Array, next: Uint8Array) {
  const tmp = mkdtempSync(join(tmpdir(), "wh-merge-"))
  try {
    const files = [
      ["yours", local],
      ["base", base],
      ["upstream", next],
    ].map(([name, data]) => {
      const f = join(tmp, name as string)
      writeFileSync(f, LF(data as Uint8Array))
      return f
    })
    const r = await git.runBytes(
      ["merge-file", "-p", "-L", "yours", "-L", "base", "-L", "upstream", ...files],
      tmp,
    )
    if (r.code < 0 || r.code > 127) throw new ops.OpsError(`git merge-file failed: ${r.stderr.slice(0, 200)}`)
    return { merged: r.stdout, conflicts: r.code }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Upstream's version with what is yours carried over: a blocked file's blocks, or a blocked JSON file's own keys. */
function carry(local: Uint8Array, next: Uint8Array, kind: ops.FileKind, old: ops.LockEntry): Uint8Array {
  if (kind !== "blocked") return next
  // A file that was managed before (not yet blocked) had only kernel keys.
  if (ops.jsonObject(next))
    return ops.carryJson(local, next, old.kind === "blocked" ? (old.keys ?? []) : (ops.jsonKeys(local) ?? []))
  return ops.carryBlocks(local, next)
}

function write(path: string, data: Uint8Array) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

export async function releaseTags(cache: string): Promise<string[]> {
  return (await git.run(["tag", "--list", "v*"], cache)).stdout.split("\n").filter(Boolean)
}

async function isAncestor(cache: string, a: string, b: string): Promise<boolean> {
  return (await git.run(["merge-base", "--is-ancestor", a, b], cache, { check: false })).code === 0
}

async function showText(cache: string, rev: string, rel: string): Promise<string | null> {
  try {
    return new TextDecoder().decode(await show(cache, rev, rel))
  } catch {
    return null
  }
}

export interface UpgradeResult {
  changes: Change[]
  version: string
  commit: string
  /** What was upgraded to: a tag, a ref given with --ref, or HEAD. */
  ref: string
  /** Set when nothing was done, saying why. */
  note?: string
  whatsNew: string
  newSkills: Record<string, Yaml>
}

export async function upgrade(
  root: string,
  opts: { ref?: string; source?: string; dryRun?: boolean; allowDirty?: boolean } = {},
): Promise<UpgradeResult> {
  const lock = ops.readLock(root)
  const cfg = new Ops(root)
  const template: Record<string, string> = {}
  for (const [k, v] of Object.entries(cfg.template)) template[k] = String(v)
  const source = opts.source ?? template.source
  if (!source) throw new ops.OpsError("ops.yaml has no template.source; pass --source <url or path>")
  if (!opts.allowDirty) {
    const dirty = (await git.status(root)).map((e) => e.path).filter((n) => !/^(records|\.cache)\//.test(n))
    if (dirty.length)
      throw new ops.OpsError(
        `commit or stash these first, so the upgrade is a clean diff: ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? " …" : ""}`,
      )
  }
  const cache = await bareCache(source)
  const release = opts.ref ? null : latestRelease(await releaseTags(cache))
  const ref = opts.ref ?? release?.tag ?? "HEAD"
  const newRev = await revParse(cache, ref)
  if (!newRev) throw new ops.OpsError(`${ref} is not a branch, tag or commit in ${source}`)
  const oldRev = template.commit
  const haveBase = Boolean(oldRev && (await revParse(cache, oldRev)))
  const installed = template.version ?? ""
  if (release && oldRev && newRev !== oldRev) {
    const newer = compareVersions(installed, release.version)
    if ((newer !== null && newer > 0) || (haveBase && (await isAncestor(cache, newRev, oldRev))))
      return {
        changes: [],
        version: installed,
        commit: oldRev,
        ref,
        note: `the installed kernel (${installed} at ${oldRev.slice(0, 8)}) is already past the latest release ${release.tag}; pass --ref HEAD for the newest commits`,
        whatsNew: "",
        newSkills: {},
      }
  }
  const manifest = ops.parseManifest(new TextDecoder().decode(await show(cache, newRev, "kernel.yaml")))
  const newKernel = ops.selectKernel(manifest, await lsTree(cache, newRev))
  const oldFiles = lock.files
  const changes: Change[] = []
  const newLock: Record<string, ops.LockEntry> = {}
  const add = (path: string, action: Change["action"], detail = "") => changes.push({ path, action, detail })

  for (const rel of [...new Set([...Object.keys(oldFiles), ...Object.keys(newKernel)])].toSorted()) {
    const old = oldFiles[rel]
    const kind = newKernel[rel]
    const p = join(root, rel)
    if (old?.kind === "seeded") {
      newLock[rel] = old
      continue
    }
    if (!kind) {
      if (!old || !existsSync(p)) continue
      if (ops.fileHash(p, old.kind, old.keys) === old.sha256) {
        add(rel, "remove")
        if (!opts.dryRun) unlinkSync(p)
      } else add(rel, "kept-removed", "removed upstream; your edited copy stays and is no longer kernel")
      continue
    }
    const next = await show(cache, newRev, rel)
    const entry = ops.lockEntry(next, kind)
    const nextHash = entry.sha256
    newLock[rel] = entry
    if (!existsSync(p)) {
      add(rel, "add", old ? "was missing here; restored" : "")
      if (!opts.dryRun) write(p, next)
      continue
    }
    if (!old) {
      if (ops.fileHash(p, kind, entry.keys) !== nextHash) {
        add(rel, "conflict", `a local file has this name; upstream version written to ${rel}.upstream`)
        if (!opts.dryRun) write(join(root, `${rel}.upstream`), next)
      }
      continue
    }
    const edited = ops.fileHash(p, old.kind, old.keys) !== old.sha256
    if (nextHash === old.sha256 && kind === old.kind && String(entry.keys) === String(old.keys)) {
      if (edited) add(rel, "keep", "your edit stays; unchanged upstream")
      continue
    }
    if (!edited) {
      add(rel, "update", kind === "blocked" ? "your blocks kept" : "")
      if (!opts.dryRun) write(p, carry(readFileSync(p), next, kind, old))
      continue
    }
    if (!haveBase || !oldRev) {
      add(
        rel,
        "conflict",
        `edited here and upstream, no base to merge from; upstream written to ${rel}.upstream`,
      )
      if (!opts.dryRun) write(join(root, `${rel}.upstream`), next)
      continue
    }
    const { merged, conflicts } = await merge3(readFileSync(p), await show(cache, oldRev, rel), next)
    add(
      rel,
      conflicts ? "conflict" : "merge",
      conflicts ? `${conflicts} conflict(s) marked in the file` : "your edit and upstream merged",
    )
    if (!opts.dryRun) write(p, merged)
  }

  for (const [rel, seed] of Object.entries(manifest.seeded)) {
    if (newLock[rel]) continue
    const p = join(root, rel)
    if (existsSync(p)) {
      newLock[rel] = { kind: "seeded", sha256: ops.fileHash(p) }
      continue
    }
    const data = await show(cache, newRev, ops.seedSource(seed, cfg.mode))
    newLock[rel] = { kind: "seeded", sha256: ops.bytesHash(data) }
    add(rel, "seed", "new in this version; yours from now on")
    if (!opts.dryRun) write(p, data)
  }

  const changelog = (await showText(cache, newRev, "CHANGELOG.md")) ?? ""
  const news = installed ? whatsNew(changelog, installed) : ""

  const skillsSeed = manifest.seeded["skills.yaml"]
  const newSkills: Record<string, Yaml> = {}
  if (skillsSeed) {
    const seedPath = ops.seedSource(skillsSeed, cfg.mode)
    const next = skillEntries(await showText(cache, newRev, seedPath))
    const before = haveBase && oldRev ? skillEntries(await showText(cache, oldRev, seedPath)) : {}
    const mineText = existsSync(join(root, "skills.yaml"))
      ? readFileSync(join(root, "skills.yaml"), "utf-8")
      : null
    const mine = skillEntries(mineText)
    const declined = new Set(declinedSkills(mineText))
    for (const [name, entry] of Object.entries(next))
      if (!(name in before) && !(name in mine) && !declined.has(name)) newSkills[name] = entry
  }

  if (!opts.dryRun) {
    const nextTemplate = { ...template, source, version: manifest.version, commit: newRev }
    ops.writeOpsYaml(root, { ...cfg.ops, template: nextTemplate })
    ops.writeLock(root, nextTemplate, newLock)
    const notes: UpgradeNotes = {
      at: new Date().toISOString(),
      from: { version: installed, commit: oldRev ?? "" },
      to: { version: manifest.version, commit: newRev },
      newSkills,
    }
    writeFileSync(notesFile(root), `${JSON.stringify(notes, null, 1)}\n`)
  }
  return { changes, version: manifest.version, commit: newRev, ref, whatsNew: news, newSkills }
}
