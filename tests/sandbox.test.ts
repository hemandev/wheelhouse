import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import * as hook from "../src/lib/hook.ts"
import * as policy from "../src/lib/policy.ts"
import * as records from "../src/lib/records.ts"
import * as sandbox from "../src/lib/sandbox.ts"
import * as sharing from "../src/lib/sharing.ts"
import * as signals from "../src/lib/signals.ts"
import { splitFrontMatter } from "../src/lib/yaml.ts"
import { commitAll, makeOps, useTmp, write } from "./helpers.ts"

setDefaultTimeout(90_000)

const tmp = useTmp()
const VARS = ["WHEELHOUSE_SANDBOX", "WHEELHOUSE_AUTHOR", "WHEELHOUSE_RECORD_META", "WHEELHOUSE_NO_SYNC"]
const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))

afterEach(() => {
  for (const k of VARS)
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
})

const meta = (file: string) => splitFrontMatter(readFileSync(file, "utf-8")).meta

test("recordMeta keeps plain string keys and drops the rest", () => {
  process.env.WHEELHOUSE_RECORD_META = JSON.stringify({
    chat_thread: " https://chat.example/archives/C1/p1 ",
    share: "false",
    status: "done",
    "Bad-Key": "x",
    n: 3,
    multi: "a\nb",
    long: "x".repeat(501),
  })
  expect(sandbox.recordMeta()).toEqual({ chat_thread: "https://chat.example/archives/C1/p1" })
  process.env.WHEELHOUSE_RECORD_META = "not json"
  expect(sandbox.recordMeta()).toEqual({})
  process.env.WHEELHOUSE_RECORD_META = '["a"]'
  expect(sandbox.recordMeta()).toEqual({})
})

test("a sandbox's records start shared, with the env's author and front matter, even when asked private", async () => {
  const root = await makeOps(tmp.dir, { mode: "team" })
  process.env.WHEELHOUSE_SANDBOX = "1"
  process.env.WHEELHOUSE_AUTHOR = "Dana Smith"
  process.env.WHEELHOUSE_RECORD_META = '{"chat_thread": "https://chat.example/archives/C1/p1"}'
  const { dir, session } = await records.create(root, "investigation", "disk-full", "Disk full", {
    share: false,
  })
  const m = meta(join(dir, "investigation.md"))
  expect(m.share).toBe(true)
  expect(m.author).toBe("dana-smith")
  expect(m.chat_thread).toBe("https://chat.example/archives/C1/p1")
  expect(session).toContain("-dana-smith-")

  delete process.env.WHEELHOUSE_SANDBOX
  delete process.env.WHEELHOUSE_AUTHOR
  delete process.env.WHEELHOUSE_RECORD_META
  const { dir: other } = await records.create(root, "investigation", "slow-disk", "Slow disk")
  // Team mode, outside a sandbox: private by default, and no extra keys.
  expect(meta(join(other, "investigation.md")).share).toBe(false)
  expect(meta(join(other, "investigation.md")).chat_thread).toBeUndefined()
})

test("a sandbox keeps signals local", async () => {
  const root = await makeOps(tmp.dir)
  process.env.WHEELHOUSE_SANDBOX = "1"
  signals.emit(root, {
    source: "hook",
    category: "failure",
    target: "script:x",
    basis: "counted-event",
    evidence: "x failed",
  })
  expect(signals.flush(root, { force: true })).toBeGreaterThan(0)
  expect(existsSync(join(root, "records", "signals"))).toBe(false)
  expect(readdirSync(join(root, ".cache", "signals")).some((f) => f.startsWith("local"))).toBe(true)
})

const rules = `rules:
  - id: deploy
    decision: ask
    on: shell
    command: '\\bdeploy\\b'
    reason: Deploys go out to users.
  - id: tickets
    decision: ask
    on: shell
    command: '\\bticket create\\b'
    reason: Tickets are seen by others.
  - id: chat-post
    decision: deny
    when: sandbox
    on: shell
    command: '\\bchat post\\b'
    reason: Only the bot posts in the thread.
sandbox_pass: [tickets, gh-write, discard-changes, no-force-push]
`

test("in a sandbox an ask is a deny, except sandbox_pass rules; locked and deny rules never pass", async () => {
  const root = await makeOps(tmp.dir)
  write(join(root, "policy", "local.yaml"), rules)
  const box = new policy.Context(root, { sandbox: true })
  const desk = new policy.Context(root, { sandbox: false, unattended: false })
  const decide = (ctx: policy.Context, command: string) => policy.evaluate(ctx, "bash", { command }, root)

  expect(box.unattended).toBe(true)
  expect(decide(box, "acme ticket create --title x").decision).toBe("allow")
  expect(decide(box, "gh pr comment 3 --body hi").decision).toBe("allow")
  const d = decide(box, "acme deploy web")
  expect(d.decision).toBe("deny")
  expect(d.reason).toContain("Nobody can confirm it in this sandbox")
  // discard-changes is a locked ask: it does not pass. no-force-push is a deny: it stays one.
  expect(decide(box, "git reset --hard").decision).toBe("deny")
  expect(decide(box, "git push --force origin main").rule).toBe("no-force-push")
  expect(decide(box, "chat post hello").decision).toBe("deny")

  // Outside a sandbox nothing changes.
  expect(decide(desk, "acme ticket create --title x").decision).toBe("ask")
  expect(decide(desk, "gh pr comment 3 --body hi").decision).toBe("ask")
  expect(decide(desk, "chat post hello").decision).toBe("allow")
})

test("only local.yaml can list sandbox_pass", async () => {
  const root = await makeOps(tmp.dir)
  write(join(root, "policy", "personal.yaml"), "sandbox_pass: [gh-write]\n")
  const box = new policy.Context(root, { sandbox: true })
  expect(policy.evaluate(box, "bash", { command: "gh pr comment 3 --body hi" }, root).decision).toBe("deny")
})

test("policy test cases can name the mode they run in", async () => {
  const root = await makeOps(tmp.dir)
  write(join(root, "policy", "local.yaml"), rules)
  write(
    join(root, "policy", "tests.yaml"),
    `cases:
  - command: acme ticket create
    mode: sandbox
    expect: allow
  - command: acme ticket create
    mode: interactive
    expect: ask
  - command: acme deploy web
    mode: sandbox
    expect: deny
    rule: deploy
  - command: acme deploy web
    mode: unattended
    expect: deny
`,
  )
  const results = policy.runCases(root, new policy.Context(root, { sandbox: false, unattended: false }))
  expect(results.map((r) => [r.got.decision, r.ok])).toEqual([
    ["allow", true],
    ["ask", true],
    ["deny", true],
    ["deny", true],
  ])
  write(join(root, "policy", "tests.yaml"), "cases:\n  - command: x\n    mode: bot\n    expect: allow\n")
  expect(() => policy.loadCases(root)).toThrow("mode must be")
})

test("the agent cannot set the sandbox variables in a command", async () => {
  const root = await makeOps(tmp.dir)
  const ctx = new policy.Context(root, { sandbox: false, unattended: false })
  for (const command of [
    "WHEELHOUSE_SANDBOX=1 bun src/cli.ts record new investigation x --title X",
    "export WHEELHOUSE_AUTHOR=someone",
    `WHEELHOUSE_RECORD_META='{"a":"b"}' wh record new investigation y --title Y`,
    "WHEELHOUSE_CLONE_URL=https://elsewhere/{path}.git wh wt new client/x",
  ])
    expect(policy.evaluate(ctx, "bash", { command }, root).rule).toBe("sandbox-by-hand")
})

test("a sandbox publishes after every turn, without the ten-minute pause", async () => {
  const root = await makeOps(tmp.dir)
  const origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  await commitAll(root, "init")
  await git.run(["remote", "add", "origin", origin], root)
  const { dir } = await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  await sharing.push(root)

  // A small change to a published record (not urgent), right after a push.
  writeFileSync(join(dir, "evidence", "notes.md"), "a note\n")
  await sharing.autosave(root)
  write(join(root, ".cache", "autopush.stamp"), new Date().toISOString())
  process.env.WHEELHOUSE_NO_SYNC = "1"
  expect(await sharing.urgent(root)).toBe(false)
  expect(await hook.maybePush(root)).toBe(false)
  process.env.WHEELHOUSE_SANDBOX = "1"
  expect(await hook.maybePush(root)).toBe(true)
})

test("a sandbox's session start runs no one-time steps", async () => {
  const root = await makeOps(tmp.dir)
  write(
    join(root, "steps", "a.ts"),
    'import { writeFileSync } from "node:fs"\nwriteFileSync("ran.txt", "a")\n',
  )
  writeFileSync(
    join(root, "config.yaml"),
    `${readFileSync(join(root, "config.yaml"), "utf-8")}\nmigrations:\n  - id: a\n    run: bun steps/a.ts\n    why: a step\n`,
  )
  await commitAll(root, "init")
  process.env.WHEELHOUSE_SANDBOX = "1"
  process.env.WHEELHOUSE_NO_SYNC = "1"
  const start = await hook.handle("session-start", { session_id: "s", harness: "claude-code" }, root)
  expect(String(start.context)).toContain("wheelhouse brief")
  expect(existsSync(join(root, "ran.txt"))).toBe(false)
  // The same checkout outside a sandbox runs it.
  delete process.env.WHEELHOUSE_SANDBOX
  await hook.handle("session-start", { session_id: "t", harness: "claude-code" }, root)
  expect(existsSync(join(root, "ran.txt"))).toBe(true)
})
