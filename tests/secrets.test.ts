import { beforeEach, expect, test } from "bun:test"
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as creds from "../src/lib/creds.ts"
import * as policy from "../src/lib/policy.ts"
import * as sharing from "../src/lib/sharing.ts"
import { checkRequirements } from "../src/lib/skills.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
  rmSync(creds.file(), { force: true })
})

const run = async (stdin: string, ...args: string[]) => {
  const p = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), ...args], {
    cwd: root,
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      WHEELHOUSE_ROOT: root,
      WHEELHOUSE_STATE_DIR: process.env.WHEELHOUSE_STATE_DIR,
      WHEELHOUSE_NO_SYNC: "1",
    },
  })
  return {
    code: await p.exited,
    out: `${await new Response(p.stdout).text()}${await new Response(p.stderr).text()}`,
  }
}

test("wh secret store: from stdin, mode 600, never printed; read and list", async () => {
  expect(creds.check("slack-token")).toMatchObject({ ok: false })
  const r = await run("xoxb-not-a-real-token\n", "secret", "store", "slack-token", "--stdin")
  expect(r.code).toBe(0)
  expect(r.out).toContain("slack-token stored")
  expect(r.out).not.toContain("xoxb")
  const f = creds.file()
  expect(lstatSync(f).isFile()).toBe(true)
  if (process.platform !== "win32") {
    // eslint-disable-next-line no-bitwise -- file permission bits, not a boolean operator
    expect((lstatSync(f).mode & 0o077) === 0).toBe(true)
  }
  expect(creds.read("slack-token")).toBe("xoxb-not-a-real-token")
  const list = await run("", "secret", "list")
  expect(list.out).toContain("slack-token")
  expect(list.out).not.toContain("xoxb")
  // A second secret merges into the same file.
  await run("https://hooks.example/x\n", "secret", "store", "hook-url", "--stdin")
  expect(creds.read("slack-token")).toBe("xoxb-not-a-real-token")
  expect(creds.check("hook-url")).toMatchObject({ ok: true })
})

test("store refuses a bad name or an empty value; the value never comes from an argument", async () => {
  expect(() => creds.store("../escape", "x")).toThrow("letters, digits and dashes")
  expect(() => creds.store("ok-name", "  ")).toThrow("empty")
  const r = await run("", "secret", "store", "empty", "--stdin")
  expect(r.code).not.toBe(0)
  expect(creds.check("empty").ok).toBe(false)
})

test("a file that cannot be trusted reads as nothing, and says why", async () => {
  if (process.platform === "win32") return
  await run("value\n", "secret", "store", "key", "--stdin")
  expect(creds.read("key")).toBe("value")
  const f = creds.file()
  const gone = `${f}.bak`
  writeFileSync(gone, readFileSync(f, "utf-8"))
  chmodSync(f, 0o600)
  chmodSync(gone, 0o600)
  rmSync(f)
  const { symlinkSync } = await import("node:fs")
  symlinkSync(gone, f)
  expect(creds.read("key")).toBeNull()
  expect(creds.check("key").why).toContain("regular file")
  rmSync(f)
  writeFileSync(f, "key: [broken\n")
  chmodSync(f, 0o600)
  expect(creds.check("key").why).toContain("parse")
  expect(creds.read("key")).toBeNull()
  rmSync(f)
  writeFileSync(f, "key: value\n")
  chmodSync(f, 0o644)
  expect(creds.check("key").why).toContain("chmod 600")
})

test("a skill can require a secret: secret:<name>", async () => {
  const before = checkRequirements(root, ["secret:slack-token"])
  expect(before[0]?.ok).toBe(false)
  await run("tok\n", "secret", "store", "slack-token", "--stdin")
  const after = checkRequirements(root, ["secret:slack-token"])
  expect(after[0]?.ok).toBe(true)
})

test("the guard keeps the agent away from the secrets file", () => {
  // The kernel rule matches the default state paths; shape the override like one.
  process.env.WHEELHOUSE_STATE_DIR = join(tmp.dir, ".local", "state", "wheelhouse")
  try {
    const ctx = new policy.Context(root)
    const path = creds.file()
    expect(creds.file().replaceAll("\\", "/")).toContain(".local/state/wheelhouse/secrets.yaml")
    const readIt = policy.evaluate(ctx, "read", { path }, root)
    expect(readIt.decision).toBe("deny")
    expect(readIt.rule).toBe("credential-files-read")
    const cat = policy.evaluate(ctx, "bash", { command: `cat ${path}` }, root)
    expect(cat.decision).toBe("ask")
    expect(cat.rule).toBe("credential-files-shell")
  } finally {
    process.env.WHEELHOUSE_STATE_DIR = join(tmp.dir, "state")
  }
})

test("WHEELHOUSE_NO_PUSH: a test run never publishes", async () => {
  process.env.WHEELHOUSE_NO_PUSH = "1"
  try {
    const hook = await import("../src/lib/hook.ts")
    expect(await hook.maybePush(root)).toBe(false)
    await expect(sharing.push(root)).rejects.toThrow("WHEELHOUSE_NO_PUSH")
  } finally {
    delete process.env.WHEELHOUSE_NO_PUSH
  }
})

void write
