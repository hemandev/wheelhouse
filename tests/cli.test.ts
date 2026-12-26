import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { COMMAND_NAMES, VERSION } from "../src/cli.ts"
import { TEMPLATE, makeOps, useTmp } from "./helpers.ts"

const tmp = useTmp()
const CLI = join(TEMPLATE, "src", "cli.ts")

async function wh(args: string[], env: Record<string, string> = {}, stdin?: string) {
  const proc = Bun.spawn(["bun", CLI, ...args], {
    env: { ...process.env, ...env },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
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

test("help, unknown commands and usage errors", async () => {
  expect((await wh([])).code).toBe(2)
  expect((await wh(["help"])).out).toContain("doctor")
  expect((await wh(["nope"])).code).toBe(2)
  expect((await wh(["record", "new"])).code).toBe(2)
  expect((await wh(["record", "list", "--bogus"])).code).toBe(2)
  expect((await wh(["version"])).out).toContain(`wh ${VERSION}`)
})

test("ops new, record new, status, policy check, hook over stdin", async () => {
  const dest = join(tmp.dir, "ops")
  const created = await wh(["ops", "new", dest, "--no-skills"])
  expect(created.code).toBe(0)
  const env = { WHEELHOUSE_ROOT: dest }
  expect(
    (await wh(["record", "new", "investigation", "disk-full", "--title", "Disk fills up"], env)).out,
  ).toContain("disk-full")
  expect((await wh(["record", "list", "--json"], env)).out).toContain('"kind": "investigation"')
  expect((await wh(["status"], env)).out).toContain("CHECKOUT")
  const check = await wh(["policy", "check", "--command", "git push --force"], env)
  expect(check.code).toBe(3)
  expect(check.out).toContain("no-force-push")
  const pre = await wh(
    ["hook", "pre-tool", "--harness", "claude-code"],
    env,
    JSON.stringify({ session_id: "s", cwd: dest, tool_name: "Bash", tool_input: { command: "git push -f" } }),
  )
  expect(JSON.parse(pre.out).hookSpecificOutput.permissionDecision).toBe("deny")
  const start = await wh(
    ["hook", "session-start", "--harness", "opencode"],
    env,
    JSON.stringify({ session_id: "s", cwd: dest }),
  )
  expect(JSON.parse(start.out).context).toContain("wheelhouse brief")
  expect((await wh(["ui"], env)).code).toBe(2)
})

test("record status and snooze take several records; the last word is the status or the days", async () => {
  const dest = join(tmp.dir, "ops-batch")
  await wh(["ops", "new", dest, "--no-skills"])
  const env = { WHEELHOUSE_ROOT: dest }
  for (const slug of ["alpha", "beta"])
    await wh(["record", "new", "investigation", slug, "--title", slug.toUpperCase()], env)
  const st = await wh(["record", "status", "alpha", "beta", "archived", "--note", "tidy pass"], env)
  expect(st.code).toBe(0)
  expect(st.out.match(/status archived/g)).toHaveLength(2)
  const listed = await wh(["record", "list", "--all", "--json"], env)
  expect(listed.out.match(/"status": "archived"/g)).toHaveLength(2)
  expect((await wh(["record", "list", "--json"], env)).out).not.toContain('"archived"')
  const sn = await wh(["record", "status", "alpha", "beta", "open"], env)
  expect(sn.out.match(/status open/g)).toHaveLength(2)
  expect((await wh(["record", "snooze", "alpha", "beta", "14"], env)).out.match(/kept until/g)).toHaveLength(
    2,
  )
  expect((await wh(["record", "tidy", "--json"], env)).out.trim()).toBe("[]")
  expect((await wh(["record", "snooze", "alpha", "two-weeks"], env)).code).toBe(2)
})

test("every wh command the docs and skills mention exists", async () => {
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (n.endsWith(".md")) files.push(p)
    }
  }
  for (const d of ["docs", ".agents/skills"]) if (existsSync(join(TEMPLATE, d))) walk(join(TEMPLATE, d))
  for (const f of ["README.md", "AGENTS.md", "CONTRIBUTING.md"]) files.push(join(TEMPLATE, f))
  const missing: string[] = []
  for (const f of files) {
    if (f.includes("/node_modules/")) continue
    for (const m of readFileSync(f, "utf-8").matchAll(/`wh ([a-z][a-z-]*)/g))
      if (!COMMAND_NAMES.includes(m[1] ?? "")) missing.push(`${f.slice(TEMPLATE.length + 1)}: wh ${m[1]}`)
  }
  expect(missing).toEqual([])
})

test("setup shim writes a launcher that runs this kernel", async () => {
  const dir = join(tmp.dir, "bin")
  const r = await wh(["setup", "shim", "--dir", dir])
  expect(r.code).toBe(0)
  const file = join(dir, process.platform === "win32" ? "wh.cmd" : "wh")
  expect(readFileSync(file, "utf-8")).toContain(join("src", "cli.ts"))
  expect(r.out).toContain("warning:")
  expect(r.out).toContain("not on your PATH")
  if (process.platform !== "win32") {
    // Outside any ops repo, the shim runs the kernel it was installed from.
    const run = Bun.spawn([file, "version"], { stdout: "pipe", cwd: dir })
    expect(await new Response(run.stdout).text()).toContain(`wh ${VERSION}`)
  }
})

describe("ops new", () => {
  test("refuses a non-empty folder with exit 1", async () => {
    const root = await makeOps(tmp.dir)
    expect((await wh(["ops", "new", root, "--no-skills"])).code).toBe(1)
  })
})
