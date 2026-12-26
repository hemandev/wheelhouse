// Releasing wheelhouse. Template-only: not in kernel.yaml, so it never ships into ops repos.
//
//   bun run release <patch|minor|major|X.Y.Z> --summary "<one line>" [--dry-run]
//       From a clean checkout of the latest origin/main (the trunk): moves CHANGELOG.md's Unreleased lines
//       into a `## X.Y.Z` section that starts with the summary, bumps the version in kernel.yaml, package.json and
//       src/cli.ts, runs `bun run verify`, commits on the trunk and pushes it. That push is the release:
//       .github/workflows/release.yml then tags vX.Y.Z and publishes the notes.
//   bun scripts/release.ts version         the version, after checking the three agree and CHANGELOG.md has it
//   bun scripts/release.ts notes [X.Y.Z]   that version's CHANGELOG.md section (default: the current version)

import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

export const ROOT = resolve(import.meta.dir, "..")

export class ReleaseError extends Error {
  override name = "ReleaseError"
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

export type Bump = "patch" | "minor" | "major"

/** The version after `current` for a bump, or an explicit X.Y.Z that must be higher. */
export function nextVersion(current: string, bump: string): string {
  const m = SEMVER.exec(current)
  if (!m) throw new ReleaseError(`the current version ${current} is not X.Y.Z`)
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])]
  let next: string
  if (bump === "patch") next = `${major}.${minor}.${patch + 1}`
  else if (bump === "minor") next = `${major}.${minor + 1}.0`
  else if (bump === "major") next = `${major + 1}.0.0`
  else if (SEMVER.test(bump)) next = bump
  else throw new ReleaseError(`${bump}: say patch, minor, major or a version X.Y.Z`)
  if (Bun.semver.order(next, current) <= 0) throw new ReleaseError(`${next} is not higher than ${current}`)
  return next
}

interface Section {
  heading: string
  start: number
  end: number
}

function sections(lines: string[]): Section[] {
  const out: Section[] = []
  for (const [i, line] of lines.entries()) {
    const m = /^## (\S+)/.exec(line)
    if (!m) continue
    const last = out.at(-1)
    if (last) last.end = i
    out.push({ heading: m[1] ?? "", start: i, end: lines.length })
  }
  return out
}

const body = (lines: string[], s: Section) =>
  lines
    .slice(s.start + 1, s.end)
    .join("\n")
    .trim()

/** The changelog with Unreleased's lines moved into `## version`, which starts with the summary. */
export function cutChangelog(text: string, version: string, summary: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const all = sections(lines)
  if (all.some((s) => s.heading === version)) throw new ReleaseError(`CHANGELOG.md already has ## ${version}`)
  const unreleased = all.find((s) => s.heading === "Unreleased")
  if (!unreleased) throw new ReleaseError("CHANGELOG.md has no ## Unreleased section")
  const notes = body(lines, unreleased)
  if (!notes) throw new ReleaseError("Unreleased in CHANGELOG.md is empty: nothing to release")
  if (!summary.trim()) throw new ReleaseError('a release needs a one-line summary: --summary "..."')
  const section = ["## Unreleased", "", `## ${version}`, "", summary.trim(), "", notes, ""]
  return [...lines.slice(0, unreleased.start), ...section, ...lines.slice(unreleased.end)].join("\n")
}

/** A version's section of the changelog, without its heading. */
export function releaseNotes(text: string, version: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const s = sections(lines).find((x) => x.heading === version)
  if (!s) throw new ReleaseError(`CHANGELOG.md has no ## ${version} section`)
  return body(lines, s)
}

export const VERSION_FILES = {
  "kernel.yaml": /^(version: )(\S+)$/m,
  "package.json": /^(\s*"version": ")([^"]+)(",?)$/m,
  "src/cli.ts": /^(export const VERSION = ")([^"]+)(")$/m,
} as const

export type VersionFile = keyof typeof VERSION_FILES

/** The version each file states. */
export function readVersions(root = ROOT): Record<VersionFile, string> {
  const out = {} as Record<VersionFile, string>
  for (const [file, re] of Object.entries(VERSION_FILES) as [VersionFile, RegExp][]) {
    const m = re.exec(readFileSync(join(root, file), "utf-8"))
    if (!m?.[2]) throw new ReleaseError(`no version found in ${file}`)
    out[file] = m[2]
  }
  return out
}

/** The one version, after checking the files agree and CHANGELOG.md has a section for it. */
export function currentVersion(root = ROOT): string {
  const v = readVersions(root)
  const distinct = [...new Set(Object.values(v))]
  if (distinct.length !== 1)
    throw new ReleaseError(
      `the versions disagree: ${Object.entries(v)
        .map(([f, x]) => `${f} ${x}`)
        .join(", ")}`,
    )
  const version = distinct[0] as string
  releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf-8"), version)
  return version
}

export function setVersion(text: string, file: VersionFile, version: string): string {
  const re = VERSION_FILES[file]
  if (!re.test(text)) throw new ReleaseError(`no version found in ${file}`)
  const m = re.exec(text) as RegExpExecArray
  return `${text.slice(0, m.index)}${m[1]}${version}${m[3] ?? ""}${text.slice(m.index + m[0].length)}`
}

// ---- running it ----------------------------------------------------------------------------------------------

function run(cmd: string[], opts: { cwd?: string; quiet?: boolean } = {}): string {
  const r = Bun.spawnSync(cmd, {
    cwd: opts.cwd ?? ROOT,
    stdout: opts.quiet === false ? "inherit" : "pipe",
    stderr: opts.quiet === false ? "inherit" : "pipe",
  })
  if (r.exitCode !== 0)
    throw new ReleaseError(
      `${cmd.join(" ")} failed${r.stderr ? `: ${r.stderr.toString().trim().slice(0, 300)}` : ""}`,
    )
  return r.stdout ? r.stdout.toString().trim() : ""
}

/** The trunk: changes land on it directly, and every release is cut from it (CONTRIBUTING, "Where the work happens"). */
export const TRUNK = "main"

function preflight() {
  if (run(["git", "status", "--porcelain"])) throw new ReleaseError("commit or stash your changes first")
  run(["git", "fetch", "--quiet", "--tags", "origin", TRUNK])
  const head = run(["git", "rev-parse", "HEAD"])
  const upstream = run(["git", "rev-parse", `origin/${TRUNK}`])
  if (head !== upstream)
    throw new ReleaseError(
      `release from the latest origin/${TRUNK}: \`git switch ${TRUNK} && git pull\` (or check it out)`,
    )
}

function cut(bump: string, summary: string, dryRun: boolean): number {
  const current = currentVersion()
  const version = nextVersion(current, bump)
  const changelog = cutChangelog(readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8"), version, summary)
  const notes = releaseNotes(changelog, version)
  if (run(["git", "tag", "--list", `v${version}`]))
    throw new ReleaseError(`the tag v${version} exists already`)
  console.log(`release ${current} → ${version}\n\n${notes}\n`)
  if (dryRun) {
    console.log("dry run: nothing changed")
    return 0
  }
  preflight()
  writeFileSync(join(ROOT, "CHANGELOG.md"), changelog)
  for (const file of Object.keys(VERSION_FILES) as VersionFile[]) {
    const p = join(ROOT, file)
    writeFileSync(p, setVersion(readFileSync(p, "utf-8"), file, version))
  }
  console.log("bun run verify …")
  run(["bun", "run", "verify"], { quiet: false })
  run(["git", "add", "CHANGELOG.md", ...Object.keys(VERSION_FILES)])
  run(["git", "commit", "--quiet", "-m", `Release ${version}: ${summary.trim()}`])
  run(["git", "push", "--quiet", "origin", `HEAD:${TRUNK}`])
  console.log(`pushed to ${TRUNK}: the release workflow tags v${version} and publishes these notes`)
  return 0
}

export function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { summary: { type: "string" }, "dry-run": { type: "boolean" } },
  })
  const [action, arg] = positionals
  if (action === "version") console.log(currentVersion())
  else if (action === "notes")
    console.log(releaseNotes(readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8"), arg ?? currentVersion()))
  else if (action === "cut" && arg) return cut(arg, values.summary ?? "", Boolean(values["dry-run"]))
  else {
    console.error(
      'usage: bun run release <patch|minor|major|X.Y.Z> --summary "..." [--dry-run] | bun scripts/release.ts version | notes [X.Y.Z]',
    )
    return 2
  }
  return 0
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error
    console.error(`release: ${error.message}`)
    process.exitCode = 1
  }
}
