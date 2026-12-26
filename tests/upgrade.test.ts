import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { VERSION } from "../src/cli.ts"
import { Ops } from "../src/lib/config.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as git from "../src/lib/git.ts"
import * as ops from "../src/lib/ops.ts"
import { latestRelease, readNotes, skillsSnippet, upgrade, whatsNew } from "../src/lib/upgrade.ts"
import { TEMPLATE, commitAll, useTmp, write } from "./helpers.ts"

// Each test copies the template and runs many git commands: slow on Windows.
setDefaultTimeout(60_000)

const tmp = useTmp()
let tpl = ""
let root = ""

function edit(path: string, from: string, to: string) {
  const text = readFileSync(path, "utf-8")
  expect(text).toContain(from)
  writeFileSync(path, text.replace(from, to))
}

beforeEach(async () => {
  tpl = join(tmp.dir, "template")
  for (const rel of await ops.candidateFiles(TEMPLATE)) {
    const src = join(TEMPLATE, rel)
    if (!existsSync(src)) continue
    mkdirSync(dirname(join(tpl, rel)), { recursive: true })
    copyFileSync(src, join(tpl, rel))
  }
  await git.run(["init", "-q", "-b", "main"], tpl)
  await commitAll(tpl, "template v1")
  root = join(tmp.dir, "ops")
  await ops.create(tpl, root)
  await commitAll(root, "ops init")
})

test("replaces, merges, adds and removes; leaves your files alone", async () => {
  edit(join(tpl, "src", "cli.ts"), 'export const VERSION = "', 'export const VERSION = "9.')
  edit(join(tpl, "policy", "kernel.yaml"), "# Kernel guard rails.", "# Kernel guard rails (v2).")
  writeFileSync(join(tpl, ".agents", "skills", "setup", "extra.md"), "new upstream file\n")
  unlinkSync(join(tpl, "docs", "reference", "commands.md"))
  edit(join(tpl, "AGENTS.md"), "## The work comes first", "## The work comes first, always")
  await commitAll(tpl, "template v2")

  const kpol = join(root, "policy", "kernel.yaml")
  writeFileSync(kpol, `${readFileSync(kpol, "utf-8")}# my local note\n`)
  ops.setBlock(join(root, "AGENTS.md"), "local", "Always answer in British English.")
  writeFileSync(join(root, "repos.yaml"), "repos: {}\n# mine\n")
  await commitAll(root, "local edits")

  await upgrade(root, { dryRun: true })
  expect(readFileSync(join(root, "src", "cli.ts"), "utf-8")).not.toContain('VERSION = "9.')

  const { changes, commit } = await upgrade(root)
  const actions = Object.fromEntries(changes.map((c) => [c.path, c.action]))
  expect(actions["src/cli.ts"]).toBe("update")
  expect(actions["policy/kernel.yaml"]).toBe("merge")
  expect(actions[".agents/skills/setup/extra.md"]).toBe("add")
  expect(actions["docs/reference/commands.md"]).toBe("remove")
  expect(actions["AGENTS.md"]).toBe("update")
  expect(actions["repos.yaml"]).toBeUndefined()

  expect(readFileSync(join(root, "src", "cli.ts"), "utf-8")).toContain('VERSION = "9.')
  const merged = readFileSync(kpol, "utf-8")
  expect(merged).toContain("(v2)")
  expect(merged).toContain("# my local note")
  const agents = readFileSync(join(root, "AGENTS.md"), "utf-8")
  expect(agents).toContain("always")
  expect(agents).toContain("British English")
  expect(readFileSync(join(root, "repos.yaml"), "utf-8")).toBe("repos: {}\n# mine\n")
  expect(existsSync(join(root, "docs", "reference", "commands.md"))).toBe(false)

  expect(new Ops(root).template.commit).toBe(commit)
  const states = Object.fromEntries(ops.drift(root).map((s) => [s.path, s.state]))
  expect(states["policy/kernel.yaml"]).toBe("modified")
  expect(states["AGENTS.md"]).toBe("ok")
  expect(states["src/cli.ts"]).toBe("ok")
  expect(states["docs/reference/commands.md"]).toBeUndefined()
})

test("a blocked file edited on both sides merges and keeps its blocks", async () => {
  edit(join(tpl, "AGENTS.md"), "## The work comes first", "## The work comes first, always")
  await commitAll(tpl, "v2")
  const agents = join(root, "AGENTS.md")
  ops.setBlock(agents, "local", "Answer in British English.")
  edit(agents, "## Records", "## Records (read me)")
  await commitAll(root, "mine")
  const { changes } = await upgrade(root)
  expect(changes.find((c) => c.path === "AGENTS.md")?.action).toBe("merge")
  const text = readFileSync(agents, "utf-8")
  for (const s of ["always", "(read me)", "British English"]) expect(text).toContain(s)
})

test("conflicts are marked in the file", async () => {
  edit(join(tpl, "policy", "kernel.yaml"), "# Kernel guard rails.", "# Upstream wording.")
  await commitAll(tpl, "v2")
  edit(join(root, "policy", "kernel.yaml"), "# Kernel guard rails.", "# My wording.")
  await commitAll(root, "mine")
  const { changes } = await upgrade(root)
  expect(changes.find((c) => c.path === "policy/kernel.yaml")?.action).toBe("conflict")
  const text = readFileSync(join(root, "policy", "kernel.yaml"), "utf-8")
  expect(text).toContain("<<<<<<< yours")
  expect(text).toContain(">>>>>>> upstream")
})

test("an edit with no upstream change is kept; a new seed is written once", async () => {
  edit(join(root, "src", "cli.ts"), "wheelhouse command line", "wheelhouse command line (mine)")
  writeFileSync(join(tpl, "seed", "extra.yaml"), "x: 1\n")
  edit(join(tpl, "kernel.yaml"), "seeded:\n", "seeded:\n  extra.yaml: seed/extra.yaml\n")
  await commitAll(tpl, "v2")
  await commitAll(root, "mine")
  const { changes } = await upgrade(root)
  const actions = Object.fromEntries(changes.map((c) => [c.path, c.action]))
  expect(actions["src/cli.ts"]).toBe("keep")
  expect(actions["extra.yaml"]).toBe("seed")
  expect(readFileSync(join(root, "src", "cli.ts"), "utf-8")).toContain("(mine)")
  expect(JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files["extra.yaml"].kind).toBe("seeded")
})

test("refuses a dirty tree unless allowed; nothing to do is nothing", async () => {
  expect((await upgrade(root)).changes).toEqual([])
  writeFileSync(join(root, "repos.yaml"), "repos: {}\n# uncommitted\n")
  expect(upgrade(root)).rejects.toThrow(ops.OpsError)
  expect((await upgrade(root, { allowDirty: true })).changes).toEqual([])
})

test("latestRelease picks the highest vX.Y.Z tag; whatsNew takes the sections since a version", () => {
  expect(latestRelease(["v0.3.0", "v0.10.0", "v0.9.1", "v1.0.0-rc1", "x", "0.11.0"])).toEqual({
    tag: "v0.10.0",
    version: "0.10.0",
  })
  expect(latestRelease(["main"])).toBeNull()
  const log = "# Changelog\n\n## Unreleased\n\n- c\n\n## 0.4.0\n\n- b\n\n## 0.3.1\n\n## 0.3.0\n\n- a\n"
  expect(whatsNew(log, "0.3.0")).toBe("## Unreleased\n\n- c\n\n## 0.4.0\n\n- b")
  expect(whatsNew(log.replace("- c\n", ""), "0.4.0")).toBe("")
})

async function release(version: string, note: string) {
  const manifest = join(tpl, "kernel.yaml")
  writeFileSync(manifest, readFileSync(manifest, "utf-8").replace(/^version: .*$/m, `version: ${version}`))
  edit(join(tpl, "CHANGELOG.md"), "## Unreleased\n", `## Unreleased\n\n## ${version}\n\n- ${note}\n`)
  await commitAll(tpl, `v${version}`)
  await git.run(["tag", "-a", `v${version}`, "-m", version], tpl)
}

test("without --ref: the latest release, not HEAD; nothing to do once past it", async () => {
  edit(join(tpl, "policy", "kernel.yaml"), "# Kernel guard rails.", "# Kernel guard rails (released).")
  await release("9.0.1", "Released fix.")
  edit(join(tpl, "policy", "kernel.yaml"), "(released)", "(released, then more)")
  edit(join(tpl, "CHANGELOG.md"), "## Unreleased\n", "## Unreleased\n\n- Unreleased work.\n")
  await commitAll(tpl, "after the release")

  const dry = await upgrade(root, { dryRun: true })
  expect(dry.ref).toBe("v9.0.1")
  expect(dry.version).toBe("9.0.1")
  expect(dry.whatsNew).toContain("Released fix.")
  expect(dry.whatsNew).not.toContain("Unreleased work.")
  expect(dry.whatsNew).not.toContain(`## ${VERSION}`)

  await upgrade(root)
  expect(readFileSync(join(root, "policy", "kernel.yaml"), "utf-8")).toContain("(released)")
  expect(new Ops(root).version).toBe("9.0.1")
  await commitAll(root, "upgrade")

  const head = await upgrade(root, { ref: "HEAD" })
  expect(head.whatsNew).toContain("Unreleased work.")
  expect(readFileSync(join(root, "policy", "kernel.yaml"), "utf-8")).toContain("then more")
  await commitAll(root, "upgrade to HEAD")

  const again = await upgrade(root)
  expect(again.changes).toEqual([])
  expect(again.note).toContain("already past the latest release v9.0.1")
  expect(readFileSync(join(root, "policy", "kernel.yaml"), "utf-8")).toContain("then more")
})

test("default skills new upstream are reported, never added, and saved for doctor", async () => {
  const seed = join(tpl, "seed", "skills.yaml")
  writeFileSync(
    seed,
    `${readFileSync(seed, "utf-8")}  shiny:\n    from: git\n    url: https://example.com/skills\n    path: skills/shiny\n`,
  )
  await commitAll(tpl, "v2")
  const mine = readFileSync(join(root, "skills.yaml"), "utf-8")
  const r = await upgrade(root)
  expect(Object.keys(r.newSkills)).toEqual(["shiny"])
  expect(skillsSnippet(r.newSkills)).toContain("path: skills/shiny")
  expect(readFileSync(join(root, "skills.yaml"), "utf-8")).toBe(mine)
  expect(readNotes(root)?.newSkills).toHaveProperty("shiny")

  let c = (await doctor.run(root)).checks.find((x) => x.id === "new-defaults")
  expect(c?.state).toBe("info")
  expect(c?.message).toContain("shiny")
  writeFileSync(
    join(root, "skills.yaml"),
    `${mine}  shiny:\n    from: git\n    url: https://example.com/skills\n    path: skills/shiny\n`,
  )
  c = (await doctor.run(root)).checks.find((x) => x.id === "new-defaults")
  expect(c).toBeUndefined()
})

test("declined default skills, and ones already installed elsewhere, are not reported", async () => {
  const seed = join(tpl, "seed", "skills.yaml")
  const entry = (name: string) =>
    `  ${name}:\n    from: git\n    url: https://example.com/skills\n    path: skills/${name}\n`
  writeFileSync(seed, `${readFileSync(seed, "utf-8")}${entry("shiny")}${entry("dull")}${entry("global")}`)
  await commitAll(tpl, "v2")
  writeFileSync(
    join(root, "skills.yaml"),
    `${readFileSync(join(root, "skills.yaml"), "utf-8")}declined: [dull]\n`,
  )
  write(join(root, ".agents", "skills", "global", "SKILL.md"), "---\nname: global\ndescription: x\n---\n")
  await commitAll(root, "decline dull; global installed")
  const r = await upgrade(root)
  expect(Object.keys(r.newSkills).toSorted()).toEqual(["global", "shiny"])
  const c = (await doctor.run(root)).checks.find((x) => x.id === "new-defaults")
  expect(c?.message).toContain("shiny")
  expect(c?.message).not.toContain("dull")
  expect(c?.message).not.toContain("global")
  expect(c?.fix).toContain("declined:")
})

test("the dry run counts files that change, not edits that stay", async () => {
  edit(join(root, "src", "cli.ts"), "wheelhouse command line", "wheelhouse command line (mine)")
  await commitAll(root, "mine")
  edit(join(tpl, "policy", "kernel.yaml"), "rules:", "# v2\nrules:")
  await commitAll(tpl, "v2")
  const proc = Bun.spawnSync(["bun", join(root, "src", "cli.ts"), "ops", "upgrade", "--dry-run"], {
    env: { ...process.env, WHEELHOUSE_ROOT: root },
    stdout: "pipe",
    stderr: "pipe",
  })
  const out = proc.stdout.toString()
  expect(out).toContain("1 file(s) would change, 1 edited here kept as they are")
  expect(out).toMatch(/keep\s+src\/cli\.ts/)
})

test("templateLatest: the latest release's commit (peeled), or HEAD without tags", async () => {
  const head = (await git.run(["rev-parse", "HEAD"], tpl)).stdout.trim()
  expect(await doctor.templateLatest(tpl, tmp.dir)).toEqual({ latest: head })
  await release("9.0.1", "x")
  const tagged = (await git.run(["rev-parse", "HEAD"], tpl)).stdout.trim()
  edit(join(tpl, "CHANGELOG.md"), "## Unreleased\n", "## Unreleased\n\n- more\n")
  await commitAll(tpl, "later")
  expect(await doctor.templateLatest(tpl, tmp.dir)).toEqual({ latest: tagged, version: "9.0.1" })

  writeFileSync(
    doctor.syncFile(root),
    JSON.stringify({ at: "", template: { latest: tagged, version: "9.0.1" } }),
  )
  const c = (await doctor.run(root)).checks.find((x) => x.id === "upstream")
  expect(c?.state).toBe("warn")
  expect(c?.message).toContain(`${VERSION} → 9.0.1`)
})

test("Claude settings: the kernel's hooks are upgraded, your permissions and plugins stay", async () => {
  const settings = join(root, ".claude", "settings.json")
  const lock = () => JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files[".claude/settings.json"]
  expect(lock().kind).toBe("blocked")
  expect(lock().keys).toEqual(["hooks"])
  const mine = JSON.parse(readFileSync(settings, "utf-8"))
  mine.permissions = { allow: ["Bash(make test)"] }
  mine.enabledPlugins = { "chat@team": true }
  writeFileSync(settings, JSON.stringify(mine, null, 2))
  await commitAll(root, "team permissions")
  expect(ops.drift(root).find((d) => d.path === ".claude/settings.json")?.state).toBe("ok")

  const tplSettings = join(tpl, ".claude", "settings.json")
  const next = JSON.parse(readFileSync(tplSettings, "utf-8"))
  next.hooks.SessionEnd = [{ hooks: [{ type: "command", command: "bun x" }] }]
  writeFileSync(tplSettings, JSON.stringify(next, null, 2))
  await commitAll(tpl, "v2")
  const { changes } = await upgrade(root)
  expect(changes.find((c) => c.path === ".claude/settings.json")?.action).toBe("update")
  const after = JSON.parse(readFileSync(settings, "utf-8"))
  expect(after.hooks.SessionEnd).toBeDefined()
  expect(after.permissions).toEqual({ allow: ["Bash(make test)"] })
  expect(after.enabledPlugins).toEqual({ "chat@team": true })
  expect(ops.drift(root).find((d) => d.path === ".claude/settings.json")?.state).toBe("ok")
})

test("Claude settings, from a release where they were a managed file: unedited is replaced, edited is merged", async () => {
  const base = JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8"))
  base.files[".claude/settings.json"] = {
    kind: "managed",
    sha256: ops.fileHash(join(root, ".claude", "settings.json")),
  }
  writeFileSync(join(root, "ops.lock"), JSON.stringify(base, null, 2))
  await commitAll(root, "an older lock")
  const tplSettings = join(tpl, ".claude", "settings.json")
  writeFileSync(tplSettings, readFileSync(tplSettings, "utf-8").replace('"timeout": 60', '"timeout": 90'))
  await commitAll(tpl, "v2")
  const { changes } = await upgrade(root)
  expect(changes.find((c) => c.path === ".claude/settings.json")?.action).toBe("update")
  expect(JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files[".claude/settings.json"].kind).toBe(
    "blocked",
  )
})

test("carryJson keeps your keys and drops the kernel's old ones", () => {
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
  const out = JSON.parse(
    new TextDecoder().decode(
      ops.carryJson(enc({ hooks: 1, gone: 2, permissions: 3 }), enc({ hooks: 4 }), ["hooks", "gone"]),
    ),
  )
  expect(out).toEqual({ hooks: 4, permissions: 3 })
})

test("Codex hook upgrades keep project metadata", async () => {
  const file = ".codex/hooks.json"
  const settings = join(root, file)
  const mine = JSON.parse(readFileSync(settings, "utf-8"))
  mine.description = "Project hooks"
  writeFileSync(settings, JSON.stringify(mine, null, 2))
  await commitAll(root, "project description")
  const next = JSON.parse(readFileSync(join(tpl, file), "utf-8"))
  next.hooks.Stop[0].hooks[0].timeout = 45
  writeFileSync(join(tpl, file), JSON.stringify(next, null, 2))
  await commitAll(tpl, "new hook timeout")
  await upgrade(root)
  expect(JSON.parse(readFileSync(settings, "utf-8"))).toEqual({ ...next, description: "Project hooks" })
})
