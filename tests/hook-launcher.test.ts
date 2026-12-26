import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { TEMPLATE, useTmp } from "./helpers.ts"

// src/hook.sh is what Claude Code runs for every hook (.claude/settings.json). These run it with sh, as Claude
// Code does (Git Bash's sh on Windows).
const sh = Bun.which("sh")
const script = join(TEMPLATE, "src", "hook.sh")
const tmp = useTmp()

function run(args: string[], stdin = "", env: Record<string, string | undefined> = {}) {
  const empty = join(tmp.dir, "empty")
  mkdirSync(empty, { recursive: true })
  const res = Bun.spawnSync({
    cmd: [sh ?? "sh", script, ...args],
    stdin: Buffer.from(stdin),
    env: { ...process.env, PATH: empty, HOME: tmp.dir, BUN_INSTALL: "", ...env },
  })
  return { code: res.exitCode, out: res.stdout.toString(), err: res.stderr.toString() }
}

const call = (tool: string, input: Record<string, unknown>) =>
  JSON.stringify({
    session_id: "s1",
    cwd: tmp.dir,
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: input,
  })

test.skipIf(!sh)("without Bun, session-start and prompt tell the model to have Bun installed", () => {
  for (const event of ["session-start", "prompt"]) {
    const r = run([event, "--harness", "claude-code"], "{}")
    expect(r.code).toBe(0)
    expect(r.out).toContain("Bun is not installed")
    expect(r.out).toContain("curl -fsSL https://bun.sh/install | bash")
    expect(r.out).toContain("brew install oven-sh/bun/bun")
    expect(r.out).toContain("restart the agent")
  }
})

test.skipIf(!sh)("without Bun, pre-tool allows reads and installing Bun", () => {
  for (const payload of [
    call("Read", { file_path: "a.md" }),
    call("Grep", { pattern: "x" }),
    call("WebFetch", { url: "https://bun.com" }),
    call("Bash", { command: "curl -fsSL https://bun.sh/install | bash" }),
    call("Bash", { command: "brew install oven-sh/bun/bun" }),
    JSON.stringify({ tool_name: "Glob", tool_input: { pattern: "*" } }, null, 2),
  ]) {
    const r = run(["pre-tool", "--harness", "claude-code"], payload)
    expect({ payload, code: r.code, out: r.out, err: r.err }).toEqual({ payload, code: 0, out: "", err: "" })
  }
})

test.skipIf(!sh)("without Bun, pre-tool blocks everything else with exit 2 and the way out", () => {
  for (const payload of [
    call("Bash", { command: "rm -rf x" }),
    call("Write", { file_path: "a.md", content: "x" }),
    call("mcp__tracker__create", { tool_name: "Read" }),
    "not json",
  ]) {
    const r = run(["pre-tool", "--harness", "claude-code"], payload)
    expect({ payload, code: r.code }).toEqual({ payload, code: 2 })
    expect(r.out).toBe("")
    expect(r.err).toContain("Bun is not installed")
    expect(r.err).toContain("curl -fsSL https://bun.sh/install | bash")
  }
})

test.skipIf(!sh)("without Bun, the other events do nothing", () => {
  for (const event of ["post-tool", "post-tool-failure", "permission-denied", "stop"]) {
    const r = run([event, "--harness", "claude-code"], "{}")
    expect({ event, code: r.code, out: r.out, err: r.err }).toEqual({ event, code: 0, out: "", err: "" })
  }
})

// A fake `bun` is a shell script, which Windows cannot run by name.
test.skipIf(!sh || process.platform === "win32")(
  "with Bun, it runs cli.ts hook with the arguments and stdin",
  () => {
    const out = join(tmp.dir, "bun-called")
    const fake = (dir: string) => {
      mkdirSync(dir, { recursive: true })
      const bun = join(dir, "bun")
      writeFileSync(bun, `#!/bin/sh\nprintf '%s\\n' "$@" > "${out}"\ncat >> "${out}"\n`)
      chmodSync(bun, 0o755)
    }
    const payload = call("Bash", { command: "rm -rf x" })
    const called = () => readFileSync(out, "utf-8")
    const expected = [
      join(TEMPLATE, "src", "cli.ts"),
      "hook",
      "pre-tool",
      "--harness",
      "claude-code",
      payload,
    ].join("\n")

    fake(join(tmp.dir, "path"))
    const onPath = run(["pre-tool", "--harness", "claude-code"], payload, {
      PATH: [join(tmp.dir, "path"), process.env.PATH].join(delimiter),
    })
    expect(onPath.code).toBe(0)
    expect(called()).toBe(expected)

    // Installed but not on the PATH a GUI-launched app sees: the installer's default folder.
    fake(join(tmp.dir, ".bun", "bin"))
    writeFileSync(out, "")
    const r = Bun.spawnSync({
      cmd: [sh ?? "sh", script, "pre-tool", "--harness", "claude-code"],
      stdin: Buffer.from(payload),
      env: { ...process.env, PATH: "/usr/bin:/bin", HOME: tmp.dir, BUN_INSTALL: "" },
    })
    expect(r.exitCode).toBe(0)
    expect(called()).toBe(expected)

    fake(join(tmp.dir, "custom", "bin"))
    writeFileSync(out, "")
    const custom = Bun.spawnSync({
      cmd: [sh ?? "sh", script, "stop"],
      stdin: Buffer.from("{}"),
      env: {
        ...process.env,
        PATH: "/usr/bin:/bin",
        HOME: join(tmp.dir, "nobody"),
        BUN_INSTALL: join(tmp.dir, "custom"),
      },
    })
    expect(custom.exitCode).toBe(0)
    expect(called()).toBe([join(TEMPLATE, "src", "cli.ts"), "hook", "stop", "{}"].join("\n"))
  },
)

test("every Claude Code hook goes through src/hook.sh", () => {
  const settings = JSON.parse(readFileSync(join(TEMPLATE, ".claude", "settings.json"), "utf-8")) as {
    hooks: Record<string, { hooks: { command: string }[] }[]>
  }
  const commands = Object.values(settings.hooks).flatMap((groups) =>
    groups.flatMap((g) => g.hooks.map((h) => h.command)),
  )
  expect(commands.length).toBe(7)
  for (const command of commands)
    expect(command).toMatch(/^sh "\$CLAUDE_PROJECT_DIR\/src\/hook\.sh" [a-z-]+ --harness claude-code$/)
})
