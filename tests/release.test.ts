import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  ReleaseError,
  currentVersion,
  cutChangelog,
  nextVersion,
  readVersions,
  releaseNotes,
  setVersion,
} from "../scripts/release.ts"
import { VERSION } from "../src/cli.ts"
import { TEMPLATE } from "./helpers.ts"

const LOG =
  "# Changelog\n\nIntro.\n\n## Unreleased\n\n- New thing.\n- Fixed thing.\n\n## 0.3.0\n\nThe big one.\n\n- Old.\n"

test("the three version strings agree, and CHANGELOG.md has the current version's section", () => {
  const versions = readVersions(TEMPLATE)
  expect(new Set(Object.values(versions)).size).toBe(1)
  expect(currentVersion(TEMPLATE)).toBe(VERSION)
  expect(releaseNotes(readFileSync(join(TEMPLATE, "CHANGELOG.md"), "utf-8"), VERSION).length).toBeGreaterThan(
    0,
  )
})

test("nextVersion: patch, minor, major, or an explicit higher version", () => {
  expect(nextVersion("0.3.0", "patch")).toBe("0.3.1")
  expect(nextVersion("0.3.4", "minor")).toBe("0.4.0")
  expect(nextVersion("0.3.4", "major")).toBe("1.0.0")
  expect(nextVersion("0.3.0", "0.5.0")).toBe("0.5.0")
  for (const bad of ["0.3.0", "0.2.9", "v0.4.0", "huge"])
    expect(() => nextVersion("0.3.0", bad)).toThrow(ReleaseError)
  expect(() => nextVersion("0.3", "patch")).toThrow(ReleaseError)
})

test("cutChangelog moves Unreleased under the version, summary first, and leaves an empty Unreleased", () => {
  const cut = cutChangelog(LOG, "0.3.1", "Small fixes.")
  expect(cut).toBe(
    "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 0.3.1\n\nSmall fixes.\n\n- New thing.\n- Fixed thing.\n\n## 0.3.0\n\nThe big one.\n\n- Old.\n",
  )
  expect(releaseNotes(cut, "0.3.1")).toBe("Small fixes.\n\n- New thing.\n- Fixed thing.")
  expect(releaseNotes(cut, "0.3.0")).toBe("The big one.\n\n- Old.")
  expect(cutChangelog(LOG.replaceAll("\n", "\r\n"), "0.3.1", "Small fixes.")).toBe(cut)
  expect(() => cutChangelog(cut, "0.3.2", "x")).toThrow("empty")
  expect(() => cutChangelog(LOG, "0.3.0", "x")).toThrow("already has")
  expect(() => cutChangelog(LOG, "0.3.1", " ")).toThrow("summary")
  expect(() => cutChangelog("# Changelog\n", "0.3.1", "x")).toThrow("no ## Unreleased")
  expect(() => releaseNotes(LOG, "9.9.9")).toThrow(ReleaseError)
})

test("setVersion changes only the version, in each file's format", () => {
  for (const file of ["kernel.yaml", "package.json", "src/cli.ts"] as const) {
    const text = readFileSync(join(TEMPLATE, file), "utf-8")
    const next = setVersion(text, file, "9.8.7")
    expect(next).not.toBe(text)
    expect(next.replace("9.8.7", VERSION)).toBe(text)
  }
  expect(() => setVersion("nothing here", "kernel.yaml", "1.0.0")).toThrow(ReleaseError)
})

test("the CLI: version, notes, a dry run, and usage", async () => {
  const run = async (...args: string[]) => {
    const proc = Bun.spawn(["bun", join(TEMPLATE, "scripts", "release.ts"), ...args], {
      stdout: "pipe",
      stderr: "pipe",
    })
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { out, err, code }
  }
  expect((await run("version")).out.trim()).toBe(VERSION)
  expect((await run("notes")).code).toBe(0)
  expect((await run("nope")).code).toBe(2)
  const unreleased = /## Unreleased\n([\s\S]*?)\n## /.exec(
    readFileSync(join(TEMPLATE, "CHANGELOG.md"), "utf-8"),
  )
  const dry = await run("cut", "patch", "--summary", "Test.", "--dry-run")
  if (unreleased?.[1]?.trim()) {
    expect(dry.code).toBe(0)
    expect(dry.out).toContain(`release ${VERSION} → ${nextVersion(VERSION, "patch")}`)
    expect(dry.out).toContain("dry run: nothing changed")
  } else expect(dry.err).toContain("nothing to release")
})

test("every package that verify checks is installed by the release workflow", () => {
  const verify = JSON.parse(readFileSync(join(TEMPLATE, "package.json"), "utf-8")).scripts.verify as string
  const workflow = readFileSync(join(TEMPLATE, ".github", "workflows", "release.yml"), "utf-8")
  for (const pkg of ["ui", "site"])
    if (verify.includes(`cd ${pkg}`))
      expect(workflow).toContain(`(cd ${pkg} && bun install --frozen-lockfile)`)
})
