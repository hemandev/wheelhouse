import { expect, test } from "bun:test"
import { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import * as ops from "../src/lib/ops.ts"
import { parse } from "../src/lib/yaml.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()

test("new writes the kernel, the seeds and the lock", async () => {
  const root = await makeOps(tmp.dir)
  const { files } = JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8"))
  expect(files["src/cli.ts"].kind).toBe("managed")
  expect(files["AGENTS.md"].kind).toBe("blocked")
  expect(files["CHANGELOG.md"].kind).toBe("managed")
  expect(files[".opencode/plugins/wheelhouse/index.ts"].kind).toBe("managed")
  for (const seeded of [
    "repos.yaml",
    ".gitignore",
    "MANUAL.md",
    "skills.yaml",
    "config.yaml",
    "policy/local.yaml",
  ])
    expect(files[seeded].kind).toBe("seeded")
  expect(files[".agents/skills/wheelhouse/SKILL.md"].kind).toBe("managed")
  expect(files[".agents/skills/init/SKILL.md"].kind).toBe("managed")
  for (const notKernel of ["kernel.yaml", "README.md", "package.json", "tsconfig.json"])
    expect(files[notKernel]).toBeUndefined()
  expect(
    Object.keys(files).some(
      (f) => f.includes("node_modules") || f.startsWith("tests/") || f.startsWith("seed/"),
    ),
  ).toBe(false)
  const meta = parse(readFileSync(join(root, "ops.yaml"), "utf-8")) as Record<string, any>
  expect(meta.mode).toBe("solo")
  expect(meta.template.version).toBe(ops.loadManifest(TEMPLATE).version)
  expect(existsSync(join(root, ".git"))).toBe(true)
  expect(meta.records).toBe("branch")
  expect(existsSync(join(root, "records", "README.md"))).toBe(true)
  expect((await git.run(["rev-parse", "--abbrev-ref", "HEAD"], join(root, "records"))).stdout.trim()).toBe(
    "records",
  )
  expect(readFileSync(join(root, ".gitignore"), "utf-8")).toContain("/records/")
  expect(existsSync(join(root, ".ignore"))).toBe(true)
  expect(existsSync(join(root, ".zed", "settings.json"))).toBe(true)
  expect(readFileSync(join(root, "MANUAL.md"), "utf-8")).toContain("## Working with me")
  if (process.platform !== "win32")
    expect(lstatSync(join(root, ".claude", "skills")).isSymbolicLink()).toBe(true)
})

test("team mode seeds the team manual", async () => {
  const root = await makeOps(tmp.dir, { mode: "team" })
  expect(readFileSync(join(root, "MANUAL.md"), "utf-8")).toContain("## How code ships")
})

test("refuses a non-empty folder or one inside the template", async () => {
  write(join(tmp.dir, "full", "x"), "x")
  expect(ops.create(TEMPLATE, join(tmp.dir, "full"))).rejects.toThrow(ops.OpsError)
  expect(ops.create(TEMPLATE, join(TEMPLATE, "inside"))).rejects.toThrow(ops.OpsError)
})

test("drift: modified, yours, missing", async () => {
  const root = await makeOps(tmp.dir)
  expect(ops.drift(root).filter((s) => s.state !== "ok" && s.state !== "yours")).toEqual([])
  const cli = join(root, "src", "cli.ts")
  writeFileSync(cli, `${readFileSync(cli, "utf-8")}\n// local\n`)
  writeFileSync(join(root, "repos.yaml"), "repos: {}\n")
  unlinkSync(join(root, ".agents", "skills", "setup", "SKILL.md"))
  const states = Object.fromEntries(ops.drift(root).map((s) => [s.path, s.state]))
  expect(states["src/cli.ts"]).toBe("modified")
  expect(states["repos.yaml"]).toBe("yours")
  expect(states[".agents/skills/setup/SKILL.md"]).toBe("missing")
})

test("CRLF line endings are not drift", async () => {
  const root = await makeOps(tmp.dir)
  const p = join(root, "policy", "kernel.yaml")
  writeFileSync(p, readFileSync(p, "utf-8").replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"))
  expect(ops.drift(root).find((s) => s.path === "policy/kernel.yaml")?.state).toBe("ok")
})

test("blocks are not drift, and setBlock edits only its block", async () => {
  const root = await makeOps(tmp.dir)
  const agents = join(root, "AGENTS.md")
  expect(ops.setBlock(agents, "repos", "| a | b |")).toBe(true)
  expect(ops.setBlock(agents, "local", "My own rule.\nAnother.")).toBe(true)
  expect(ops.setBlock(agents, "local", "My own rule.\nAnother.")).toBe(false)
  expect(ops.drift(root).find((s) => s.path === "AGENTS.md")?.state).toBe("ok")
  writeFileSync(agents, readFileSync(agents, "utf-8").replace("## The work comes first", "## Work"))
  expect(ops.drift(root).find((s) => s.path === "AGENTS.md")?.state).toBe("modified")
  expect(() => ops.setBlock(agents, "nope", "x")).toThrow(ops.OpsError)
})

test("carryBlocks keeps local block bodies in a new version", () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  const local = enc("a\n<!-- wheelhouse:begin local -->\nmine\n<!-- wheelhouse:end local -->\n")
  const next = enc(
    "b\n<!-- wheelhouse:begin local -->\ndefault\n<!-- wheelhouse:end local -->\n<!-- wheelhouse:begin new -->\nn\n<!-- wheelhouse:end new -->\n",
  )
  expect(new TextDecoder().decode(ops.carryBlocks(local, next))).toBe(
    "b\n<!-- wheelhouse:begin local -->\nmine\n<!-- wheelhouse:end local -->\n<!-- wheelhouse:begin new -->\nn\n<!-- wheelhouse:end new -->\n",
  )
})

test("selectKernel follows kernel.yaml", () => {
  const m = ops.parseManifest(
    "version: 1\nmanaged: [src/**, a.md]\nblocked: [AGENTS.md]\nexclude: ['**/node_modules/**']\n",
  )
  expect(
    ops.selectKernel(m, ["src/x.ts", "src/node_modules/y.js", "a.md", "b.md", "AGENTS.md", "docs/src/x"]),
  ).toEqual({
    "src/x.ts": "managed",
    "a.md": "managed",
    "AGENTS.md": "blocked",
  })
  expect(() => ops.parseManifest("managed: [a]\n")).toThrow(/version/)
})
