import { beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import * as hook from "../src/lib/hook.ts"
import * as records from "../src/lib/records.ts"
import * as signals from "../src/lib/signals.ts"
import { TEMPLATE, commitAll, makeOps, makeRepo, reposYaml, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
let home = ""

beforeEach(async () => {
  home = await makeRepo(tmp.dir, "homeserver", { "compose.yml": "x\n", "notes.txt": "draft\n" })
  root = await makeOps(tmp.dir, {
    repos: reposYaml("homeserver", home, "Docker compose stacks for the home server.", ["data/"]),
  })
  await commitAll(root, "init")
})

const run = (event: string, payload: hook.Payload) => hook.handle(event, payload, root)

describe("brief", () => {
  test("repos, uncommitted counts, protect, manual nudge", async () => {
    const r = await run("session-start", { session_id: "s1", cwd: root, harness: "opencode" })
    const brief = String(r.context)
    expect(brief).toContain("wheelhouse brief")
    expect(brief).toContain("homeserver")
    expect(brief).toContain("Docker compose stacks")
    expect(brief).toContain("[2 uncommitted]")
    expect(brief).toContain("[protect: data/]")
    expect(brief).toContain("MANUAL.md is missing or unfilled")
    expect(await run("session-start", { session_id: "c", child: true })).toEqual({})
    const beat = JSON.parse(readFileSync(join(root, ".cache", "heartbeat.json"), "utf-8"))
    expect(beat.opencode.event).toBe("session-start")
  })

  test("MANUAL In short, worktrees, quiet records", async () => {
    write(
      join(root, "MANUAL.md"),
      "---\ntools: {}\n---\n\n## In short\n\nOne home server, backed up nightly.\n",
    )
    await commitAll(home, "first")
    await git.run(["worktree", "add", "-q", "-b", "exp", join(tmp.dir, "homeserver-exp")], home)
    const dir = join(root, "records", "investigations", "2026-01-01-old-thing")
    write(join(dir, "investigation.md"), "---\ntitle: Old\nstatus: open\ndate: '2026-01-01'\n---\n")
    write(join(dir, "sessions", "01-start.md"), "---\ndate: '2026-01-01'\n---\n")
    const brief = await hook.brief(root)
    expect(brief).toContain("One home server, backed up nightly.")
    expect(brief).toContain("[1 worktree]")
    expect(brief).toContain("Quiet for 14+ days: old-thing")
  })

  test("the template checkout gets its own brief", async () => {
    expect(await hook.brief(TEMPLATE)).toContain("template checkout")
  })
})

describe("prompt", () => {
  test("likely repo, related records, correction cue", async () => {
    await records.create(root, "investigation", "jellyfin-stalls", "Jellyfin playback stalls")
    let r = await run("prompt", {
      session_id: "s1",
      cwd: root,
      prompt: "why does jellyfin playback stall in the compose stack",
    })
    const ctx = String(r.context)
    expect(ctx).toContain("Likely repo: homeserver")
    expect(ctx).toContain("jellyfin-stalls")
    r = await run("prompt", { session_id: "s1", cwd: root, prompt: "no, I said only the dotfiles repo" })
    expect(String(r.context)).toContain("wh signal note")
    r = await run("prompt", { session_id: "s1", cwd: root, prompt: "hello there" })
    expect(r).toEqual({})
    expect(signals.currentSession(root)).toBe("s1")
  })
})

describe("guard rails and signals", () => {
  test("pre-tool decides, and an approved ask becomes a consent signal", async () => {
    const base = { session_id: "s1", cwd: root, harness: "opencode" }
    expect(
      (await run("pre-tool", { ...base, cwd: home, tool: "bash", input: { command: "git add -A" } }))
        .decision,
    ).toBe("deny")
    expect(await run("pre-tool", { ...base, cwd: home, tool: "bash", input: { command: "ls" } })).toEqual({})
    await run("pre-tool", { ...base, tool: "bash", input: { command: "git push --force" } })
    await run("pre-tool", { ...base, tool: "bash", input: { command: "git push" }, call_id: "c1" })
    await run("post-tool", { ...base, tool: "bash", input: { command: "git push" }, call_id: "c1", exit: 0 })
    const verdicts = signals
      .loadAll(root)
      .map((s) => `${s.target}:${s.verdict}`)
      .toSorted()
    expect(verdicts).toEqual([
      "rule:git-push:approved",
      "rule:git-push:ask",
      "rule:no-force-push:deny",
      "rule:stage-all-in-path-repo:deny",
    ])
    expect(signals.loadAll(root).every((s) => s.harness === "opencode")).toBe(true)
    const status = Object.fromEntries(signals.clusters(root, true).map((c) => [c.target, c.status]))
    expect(status["rule:git-push"]).toBe("consent")
  })

  test("a failed wh command and the skills in use are recorded", async () => {
    const base = { session_id: "s2", cwd: root }
    await run("post-tool", { ...base, tool: "skill", input: { name: "investigate" } })
    await run("post-tool", {
      ...base,
      tool: "bash",
      input: { command: "bun src/cli.ts record new x" },
      exit: 2,
      output: "wh: usage: wh record new",
    })
    await run("post-tool", { ...base, tool: "bash", input: { command: "wh record lint" }, exit: 3 })
    const all = signals.loadAll(root)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      category: "failure",
      target: "script:wh record new",
      skills: ["investigate"],
    })
  })

  test("a hook error is a failure signal counted towards its session", async () => {
    write(join(root, ".cache", "sessions"), "not a folder")
    expect(
      await run("post-tool", {
        session_id: "e1",
        cwd: root,
        harness: "claude-code",
        tool: "write",
        input: {},
      }),
    ).toEqual({})
    const s = signals.loadAll(root).find((x) => x.target === "script:hook post-tool")
    expect(s).toMatchObject({
      category: "failure",
      session: signals.hashSession("e1"),
      harness: "claude-code",
    })
    expect(readFileSync(join(root, ".cache", "hook.log"), "utf-8")).toContain("post-tool")
  })

  test("a broken payload never throws; errors are logged", async () => {
    expect(await hook.handle("pre-tool", { tool: 5, input: "x" } as hook.Payload, root)).toEqual({})
    expect(await hook.handle("nope", {}, root)).toEqual({})
  })
})

describe("stop", () => {
  test("autosave commits records only, after the scan", async () => {
    const { dir, session } = await records.create(root, "investigation", "disk-full", "Disk fills up")
    await run("post-tool", { session_id: "s1", cwd: root, tool: "write", input: { filePath: session } })
    writeFileSync(join(root, "repos.yaml"), `${readFileSync(join(root, "repos.yaml"), "utf-8")}# edit\n`)
    await run("stop", { session_id: "s1", cwd: root })
    const rec = join(root, "records")
    const log = (await git.run(["log", "--oneline", "-1"], rec)).stdout
    expect(log).toContain("records: ")
    expect(log).toContain("disk-full")
    const committed = (await git.run(["show", "--name-only", "--format=", "HEAD"], rec)).stdout
    expect(committed).toContain("investigation.md")
    expect(committed).not.toContain("repos.yaml")
    expect((await git.status(root)).map((e) => e.path)).toEqual(["repos.yaml"])
    expect(dir).toContain("disk-full")
  })

  test("flushed signals are committed with the records, labelled by folder", async () => {
    signals.emit(root, {
      source: "agent",
      category: "other",
      target: "skill:init",
      basis: "inferred",
      evidence: "x",
      session: "s",
    })
    await run("stop", { session_id: "s", cwd: root })
    const log = (await git.run(["log", "--format=%s", "-1"], join(root, "records"))).stdout
    expect(log).toMatch(/^records: signals\/\d{4}-\d{2}/)
  })

  test("a secret holds the record back, without repeating it", async () => {
    const { session } = await records.create(root, "investigation", "leaky", "Leaky")
    writeFileSync(session, `${readFileSync(session, "utf-8")}\ntoken ghp_${"b".repeat(36)}\n`)
    await run("stop", { session_id: "s1", cwd: root })
    expect((await git.run(["log", "--oneline", "-1"], join(root, "records"))).stdout).toContain(
      "records: start",
    )
    const r = await run("prompt", { session_id: "s1", cwd: root, prompt: "hello" })
    expect(String(r.context)).toContain("held back")
    expect(String(r.context)).toContain("github-token")
    expect(String(r.context)).not.toContain("bbbb")
  })

  test("a record held back across turns and sessions is reported once", async () => {
    const { session } = await records.create(root, "investigation", "leaky", "Leaky")
    writeFileSync(session, `${readFileSync(session, "utf-8")}\ntoken ghp_${"b".repeat(36)}\n`)
    await run("stop", { session_id: "s1", cwd: root })
    await run("stop", { session_id: "s1", cwd: root })
    await run("stop", { session_id: "s2", cwd: root })
    signals.flush(root, { force: true })
    const held = signals.loadAll(root).filter((s) => s.target === "record:scan")
    expect(held).toHaveLength(1)
    expect(hook.heldKey("autosave held back investigations/2026-12-18-x: line 4 github-token")).toBe(
      "investigations/2026-12-18-x",
    )
  })

  test("a session file from an older hook, in another shape, still gets record checks and autosave", async () => {
    write(
      join(root, ".cache", "sessions", "old.json"),
      JSON.stringify({
        records: { a: 1 },
        recordFiles: ["x"],
        reported: { k: true },
        asked: "c1",
        skills: "investigate",
        repos: null,
        writes: { homeserver: "compose.yml" },
        baseline: [1],
        migrations: 3,
        turns: "two",
        reads: { y: 1 },
      }),
    )
    const { session } = await records.create(root, "investigation", "old-shape", "Old shape")
    const base = { session_id: "old", cwd: root }
    await run("post-tool", { ...base, tool: "write", input: { filePath: session } })
    await run("post-tool", { ...base, tool: "skill", input: { name: "investigate" }, call_id: "c1" })
    const r = await run("stop", base)
    expect(r.saved).toContain(`${records.localDate()}-old-shape`)
    expect(existsSync(join(root, ".cache", "hook.log"))).toBe(false)
    expect((await git.run(["log", "--oneline", "-1"], join(root, "records"))).stdout).toContain("old-shape")
    const state = JSON.parse(readFileSync(join(root, ".cache", "sessions", "old.json"), "utf-8"))
    expect(state.records).toEqual([`investigations/${records.localDate()}-old-shape`])
    expect(state.skills).toEqual(["investigate"])
    expect(state.turns).toBe(1)
  })

  test("normaliseSession keeps each declared field in its declared shape", () => {
    expect(hook.normaliseSession([1, 2])).toEqual({})
    expect(hook.normaliseSession(null)).toEqual({})
    const out: unknown = hook.normaliseSession({
      writes: { a: "x", b: ["y", 2] },
      asked: { c: "r", d: 1 },
      calls: 2,
      turns: "3",
      x: 1,
    })
    expect(out).toEqual({ writes: { a: [], b: ["y"] }, asked: { c: "r" }, calls: 2, x: 1 })
  })

  test("notes what the session left uncommitted, and a record changed without its session file", async () => {
    await run("session-start", { session_id: "s3", cwd: root })
    write(join(home, "compose.yml"), "y\n")
    await run("post-tool", { session_id: "s3", cwd: home, tool: "edit", input: { filePath: "compose.yml" } })
    write(join(home, "new.yml"), "n\n")
    await run("post-tool", { session_id: "s3", cwd: home, tool: "write", input: { filePath: "new.yml" } })
    const { dir } = await records.create(root, "workstream", "nas-move", "Move to the NAS")
    await run("post-tool", {
      session_id: "s3",
      cwd: root,
      tool: "edit",
      input: { filePath: join(dir, "plan.md") },
    })
    await run("stop", { session_id: "s3", cwd: root })
    const notes = hook.popNotes(root).join("\n")
    expect(notes).toContain("homeserver: compose.yml (already uncommitted before), new.yml)")
    expect(notes).toContain("workstreams/")
    expect(notes).toContain("no session file did")
    await run("stop", { session_id: "s3", cwd: root })
    expect(hook.popNotes(root).join("\n")).not.toContain("homeserver: compose.yml")
    expect(existsSync(join(root, ".cache", "sessions", "s3.json"))).toBe(true)
  })
})

describe("Claude Code", () => {
  test("payloads translate in and out", () => {
    const p = hook.fromClaude({
      session_id: "x",
      cwd: "/r",
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: "t1",
      tool_response: { exitCode: 2, stderr: "bad" },
    })
    expect(p).toMatchObject({
      session_id: "x",
      tool: "Bash",
      input: { command: "ls" },
      call_id: "t1",
      exit: 2,
      harness: "claude-code",
    })
    expect(hook.toClaude("pre-tool", { decision: "deny", reason: "no" })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    })
    expect(hook.toClaude("session-start", { context: "brief" })).toEqual({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "brief" },
    })
    expect(hook.toClaude("stop", {})).toEqual({})
  })
})

describe("Claude Code events and subagents", () => {
  test("PostToolUseFailure, PermissionDenied and subagent calls translate", () => {
    const failed = hook.fromClaude({
      session_id: "x",
      tool_name: "Bash",
      tool_input: { command: "wh doctor" },
      tool_use_id: "t2",
      error: "Command failed with exit code 3",
    })
    expect(failed).toMatchObject({ failed: true, exit: 3, output: "Command failed with exit code 3" })
    const sub = hook.fromClaude({ session_id: "main", agent_id: "a1", tool_name: "Read", tool_input: {} })
    expect(sub).toMatchObject({ child: true, parent_session_id: "main" })
    expect(hook.toClaude("stop", { saved: ["disk-full"], publishing: true })).toEqual({
      systemMessage: "wheelhouse saved disk-full (publishing the shared ones)",
    })
  })

  test("a declined ask is recorded as declined on the ask's own rule", async () => {
    const base = { session_id: "d1", cwd: root, harness: "claude-code" }
    await run("pre-tool", { ...base, tool: "bash", input: { command: "git push" }, call_id: "c9" })
    await run("permission-denied", { ...base, tool: "bash", call_id: "c9" })
    const verdicts = signals.loadAll(root).map((s) => `${s.target}:${s.verdict}`)
    expect(verdicts).toContain("rule:git-push:declined")
    expect(verdicts).not.toContain("rule:git-push:approved")
  })

  test("a subagent's writes count towards its parent session's stop", async () => {
    await run("session-start", { session_id: "p1", cwd: root })
    write(join(home, "child.yml"), "c\n")
    await run("post-tool", {
      session_id: "k1",
      child: true,
      parent_session_id: "p1",
      cwd: home,
      tool: "write",
      input: { filePath: "child.yml" },
    })
    await run("stop", { session_id: "p1", cwd: root })
    expect(hook.popNotes(root).join("\n")).toContain("child.yml")
  })
})

test("files written from the shell are tracked like a write tool's", async () => {
  await run("session-start", { session_id: "sh", cwd: root })
  write(join(home, "out.txt"), "o\n")
  await run("post-tool", {
    session_id: "sh",
    cwd: home,
    tool: "bash",
    input: { command: "echo o > out.txt" },
    exit: 0,
  })
  const r = await run("stop", { session_id: "sh", cwd: root })
  expect(hook.popNotes(root).join("\n")).toContain("homeserver: out.txt")
  expect(r).toEqual({})
})

test("stop says which records it saved", async () => {
  await records.create(root, "investigation", "disk-full", "Disk full")
  const r = await run("stop", { session_id: "sv", cwd: root })
  expect(r.saved).toEqual(["2026-01-01-disk-full".replace("2026-01-01", records.localDate())])
})

test("installed Codex commands route a turn and block unconfirmed actions", async () => {
  const { hooks } = JSON.parse(readFileSync(join(root, ".codex", "hooks.json"), "utf-8"))
  const call = (event: string, data: hook.Payload = {}) => {
    const { command } = hooks[event][0].hooks[0]
    const result = Bun.spawnSync(["sh", "-c", command], {
      cwd: join(root, "src"),
      stdin: Buffer.from(
        JSON.stringify({ hook_event_name: event, session_id: "codex-test", cwd: root, ...data }),
      ),
    })
    expect(result.exitCode).toBe(0)
    return JSON.parse(result.stdout.toString())
  }
  expect(call("SessionStart").hookSpecificOutput.additionalContext).toContain("wheelhouse brief")
  expect(call("UserPromptSubmit", { prompt: "homeserver" }).hookSpecificOutput.additionalContext).toContain(
    "homeserver",
  )
  const bash = (command: string) => call("PreToolUse", { tool_name: "Bash", tool_input: { command } })
  expect(bash("ls")).toEqual({})
  expect(bash("git push --force").hookSpecificOutput.permissionDecision).toBe("deny")
  expect(bash("git push").hookSpecificOutput.permissionDecisionReason).toContain("confirmation")
  const patch = (command: string) => ({ tool_name: "apply_patch", tool_input: { command } })
  expect(
    call(
      "PreToolUse",
      patch(
        `*** Begin Patch\n*** Update File: ${home}/notes.txt\n*** Move to: ${home}/data/notes.txt\n*** End Patch`,
      ),
    ).hookSpecificOutput.permissionDecision,
  ).toBe("deny")
  write(join(home, "new.yml"), "x\n")
  call("PostToolUse", patch(`*** Begin Patch\n*** Add File: ${home}/new.yml\n+x\n*** End Patch`))
  await records.create(root, "workstream", "codex-turn", "Codex turn")
  expect(call("Stop").systemMessage).toContain("codex-turn")
  expect(hook.popNotes(root).join("\n")).toContain("new.yml")
})
