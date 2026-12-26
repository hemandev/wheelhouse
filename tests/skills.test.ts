import { beforeEach, expect, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as skills from "../src/lib/skills.ts"
import { commitAll, makeOps, makeRepo, reposYaml, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
let source = ""

const SKILL = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Does ${name} things.\n${extra}---\n\n# ${name}\n`

beforeEach(async () => {
  root = await makeOps(tmp.dir)
  source = await makeRepo(tmp.dir, "upstream-skills", {
    "skills/a/grill/SKILL.md": SKILL("grill"),
    "skills/a/grill/agents/x.yaml": "k: v\n",
    LICENSE: "MIT\n",
  })
  await commitAll(source, "v1")
  writeFileSync(
    join(root, "skills.yaml"),
    `skills:\n  grill:\n    from: git\n    url: '${source}'\n    path: skills/a/grill\n    ref: main\n    license: LICENSE\n`,
  )
})

test("parseSkill reads front matter and wheelhouse metadata", () => {
  const dir = join(tmp.dir, "skills", "tele")
  write(
    join(dir, "SKILL.md"),
    SKILL(
      "tele",
      "metadata:\n  wheelhouse:\n    provides: telemetry\n    requires: [bin:kusto, mcp:browse]\n    check: kusto --version\n",
    ),
  )
  expect(skills.parseSkill(dir)).toMatchObject({
    name: "tele",
    problems: [],
    meta: { provides: ["telemetry"], requires: ["bin:kusto", "mcp:browse"], check: "kusto --version" },
  })
  write(join(tmp.dir, "skills", "bad", "SKILL.md"), "---\nname: other\n---\n")
  expect(skills.parseSkill(join(tmp.dir, "skills", "bad")).problems).toEqual([
    "name other does not match its folder bad",
    "no description: the agent cannot tell when to use it",
  ])
})

test("sync installs from git, pins the commit, refuses to overwrite edits", async () => {
  expect(skills.registryStatus(root)[0]?.state).toBe("missing")
  const [r] = await skills.sync(root)
  expect(r?.action).toBe("installed")
  const dir = join(root, ".agents", "skills", "grill")
  expect(readFileSync(join(dir, "SKILL.md"), "utf-8")).toContain("name: grill")
  expect(existsSync(join(dir, "agents", "x.yaml"))).toBe(true)
  expect(readFileSync(join(dir, "LICENSE"), "utf-8")).toBe("MIT\n")
  expect(readFileSync(join(dir, "SOURCE.md"), "utf-8")).toContain("skills/a/grill")
  const lock = skills.readSkillLock(root).grill
  expect(lock?.commit).toHaveLength(40)
  expect(skills.registryStatus(root)[0]?.state).toBe("ok")

  // Upstream moves on: sync keeps the pinned commit, update moves to it.
  write(join(source, "skills/a/grill/SKILL.md"), SKILL("grill", "license: v2\n"))
  await commitAll(source, "v2")
  expect((await skills.sync(root))[0]?.action).toBe("unchanged")
  expect((await skills.outdated(root))[0]?.name).toBe("grill")
  expect((await skills.sync(root, { update: true }))[0]?.action).toBe("updated")
  expect(skills.readSkillLock(root).grill?.commit).not.toBe(lock?.commit)

  // A local edit is never overwritten without --force.
  writeFileSync(join(dir, "SKILL.md"), `${readFileSync(join(dir, "SKILL.md"), "utf-8")}\nmine\n`)
  expect(skills.registryStatus(root)[0]?.state).toBe("edited")
  expect((await skills.sync(root))[0]?.action).toBe("skipped")
  expect((await skills.sync(root, { force: true }))[0]?.action).toBe("updated")
})

test("command skills, and missing requirements", async () => {
  if (process.platform === "win32") return
  const bin = join(tmp.dir, "bin")
  write(
    join(bin, "fakeskill"),
    `#!/bin/sh\nprintf -- '---\\nname: fake\\ndescription: Fake.\\n---\\n\\n# fake\\n'\n`,
  )
  chmodSync(join(bin, "fakeskill"), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  try {
    writeFileSync(
      join(root, "skills.yaml"),
      "skills:\n  fake:\n    from: command\n    run: fakeskill\n    requires: [bin:fakeskill]\n  gone:\n    from: command\n    run: nothere skill\n    requires: [bin:nothere-xyz]\n    optional: true\n",
    )
    const results = Object.fromEntries((await skills.sync(root)).map((r) => [r.name, r.action]))
    expect(results).toEqual({ fake: "installed", gone: "skipped" })
    expect(readFileSync(join(root, ".agents", "skills", "fake", "SKILL.md"), "utf-8")).toContain("name: fake")
    expect(skills.registryStatus(root).find((s) => s.name === "gone")?.state).toBe("skipped")
  } finally {
    process.env.PATH = path
  }
})

test("bad registry entries are refused", () => {
  for (const text of [
    "skills:\n  x:\n    from: ftp\n",
    "skills:\n  x:\n    from: git\n    url: a\n",
    "skills:\n  x:\n    from: command\n",
    "skills:\n  Bad_Name:\n    from: command\n    run: a\n",
  ]) {
    writeFileSync(join(root, "skills.yaml"), text)
    expect(() => skills.readRegistry(root)).toThrow(skills.SkillError)
  }
})

test("discover finds skills everywhere, labels their source, and finds duplicates", async () => {
  await skills.sync(root)
  const repo = await makeRepo(tmp.dir, "dotfiles", { ".agents/skills/dot/SKILL.md": SKILL("dot") })
  writeFileSync(join(root, "repos.yaml"), reposYaml("dotfiles", repo, "machine setup"))
  write(join(root, ".agents", "skills", "mine", "SKILL.md"), SKILL("mine"))
  const all = skills.discover(root).filter((s) => s.scope !== "user")
  const by = Object.fromEntries(all.map((s) => [s.name, `${s.source}/${s.scope}`]))
  expect(by.init).toBe("kernel/ops")
  expect(by.grill).toBe("registry/ops")
  expect(by.mine).toBe("local/ops")
  expect(by.dot).toBe("repo/repo:dotfiles")
  const dupes = skills.duplicates([
    {
      name: "x",
      scope: "ops",
      dir: "/a",
      source: "local",
      description: "",
      problems: [],
      meta: { provides: [], requires: [], check: null },
    },
    {
      name: "x",
      scope: "user",
      dir: "/b",
      source: "user",
      description: "",
      problems: [],
      meta: { provides: [], requires: [], check: null },
    },
    {
      name: "y",
      scope: "repo:z",
      dir: "/c",
      source: "repo",
      description: "",
      problems: [],
      meta: { provides: [], requires: [], check: null },
    },
  ])
  expect(dupes.map((d) => d.name)).toEqual(["x"])
  expect(dupes[0]?.userDirs).toEqual(["/b"])
})

test("duplicates say whether the copies are the same, SOURCE.md and LICENSE aside", async () => {
  await skills.sync(root)
  const pinned = join(root, ".agents", "skills", "grill")
  const user = join(tmp.dir, "home", ".agents", "skills", "grill")
  write(join(user, "SKILL.md"), readFileSync(join(pinned, "SKILL.md"), "utf-8").replaceAll("\n", "\r\n"))
  write(join(user, "agents", "x.yaml"), "k: v\n")
  const meta = { provides: [], requires: [], check: null }
  const list = (): skills.Skill[] => [
    { name: "grill", scope: "ops", dir: pinned, source: "registry", description: "", problems: [], meta },
    { name: "grill", scope: "user", dir: user, source: "user", description: "", problems: [], meta },
  ]
  expect(skills.duplicates(list())[0]).toMatchObject({ identical: true, userDirs: [user] })
  writeFileSync(join(user, "SKILL.md"), SKILL("grill", "license: mine\n"))
  expect(skills.duplicates(list())[0]?.identical).toBe(false)
})

test("checkRequirements", () => {
  process.env.WH_TEST_ENV = "1"
  const r = skills.checkRequirements(root, [
    "bin:git",
    "bin:not-a-real-binary-xyz",
    "env:WH_TEST_ENV",
    "config:signals.sink",
    "config:nope.x",
    "file:MANUAL.md",
  ])
  expect(r.map((x) => x.ok)).toEqual([true, false, true, true, false, true])
  delete process.env.WH_TEST_ENV
})
