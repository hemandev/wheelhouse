import { beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { VERSION } from "../src/cli.ts"
import * as signals from "../src/lib/signals.ts"
import { makeOps, useTmp } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

const note = (session: string, o: Partial<signals.EmitOptions> = {}) =>
  signals.emit(root, {
    source: "agent",
    category: "user-correction",
    target: "skill:init",
    basis: "user-correction",
    evidence: "init asked for repos twice",
    session,
    ...o,
  })
const guard = (session: string, target: string, verdict: string) =>
  signals.emit(root, {
    source: "hook",
    category: "guard",
    target,
    basis: "counted-event",
    evidence: `${target} ${verdict}`,
    session,
    verdict,
    detail: "",
  })

describe("scrub and fingerprint", () => {
  test("scrub replaces private details and drops credentials", () => {
    const s = signals.scrub(
      `failed in ${homedir()}/ops for me@example.com see https://x.y/z from 10.0.0.2 Acme`,
      ["acme"],
    )
    expect(s).toBe("failed in ~/ops for [email] see [link] from [ip] [redacted]")
    expect(signals.scrub(`token ghp_${"c".repeat(36)}`)).toBeNull()
    expect(signals.scrub("wrote /tmp/abc/x.txt")).toBe("wrote [temp-path]")
  })

  test("fingerprints ignore numbers, paths and quotes", () => {
    const a = signals.fingerprint("failure", "script:wh record", "exited 1 at /a/b/c.ts line 10 'foo'")
    const b = signals.fingerprint("failure", "script:wh record", "exited 2 at /x/y.ts line 99 'bar'")
    expect(a).toBe(b)
    expect(signals.fingerprint("failure", "script:wh repos", "exited 1")).not.toBe(
      signals.fingerprint("failure", "script:wh record", "exited 1"),
    )
  })
})

test("emit validates, respects the off switch, hashes the session", () => {
  expect(() => note("s", { category: "nope" })).toThrow(signals.SignalError)
  expect(() => note("s", { target: "whatever" })).toThrow(signals.SignalError)
  expect(() => note("s", { basis: "vibes" })).toThrow(signals.SignalError)
  expect(note("s", { evidence: `key AKIA${"A".repeat(16)}` })).toBeNull()
  process.env.WHEELHOUSE_SIGNALS = "0"
  expect(note("s")).toBeNull()
  delete process.env.WHEELHOUSE_SIGNALS
  const rec = note("s1", { suggest: "ask once" })
  expect(rec?.confidence).toBe("high")
  expect(rec?.session).toBe(signals.hashSession("s1"))
  expect(JSON.stringify(rec)).not.toContain('"s1"')
  expect(rec?.kernel).toBe(VERSION)
})

test("clusters: watching, ready, reproduced", () => {
  note("a")
  note("b")
  note("a")
  let [c] = signals.clusters(root)
  expect([c?.status, c?.sessions, c?.points, c?.n]).toEqual(["watching", 2, 2, 3])
  note("c")
  ;[c] = signals.clusters(root)
  expect(c?.status).toBe("ready")
  note("z", {
    evidence: "the setup skill points at a missing file",
    target: "skill:setup",
    category: "wrong-fact",
    basis: "reproduced",
  })
  expect(signals.clusters(root).find((x) => x.target === "skill:setup")?.status).toBe("ready")
  expect(signals.readyCount(root)).toBe(2)
})

test("medium confidence needs six sessions", () => {
  for (const s of "abcde") guard(s, "rule:sudo", "deny")
  expect(signals.clusters(root)[0]).toMatchObject({ sessions: 5, points: 2.5, status: "watching" })
  guard("f", "rule:sudo", "deny")
  expect(signals.clusters(root)[0]?.status).toBe("ready")
})

test("asks that are always approved are consent, hidden by default", () => {
  for (const s of "abc") {
    guard(s, "rule:git-push", "ask")
    guard(s, "rule:git-push", "approved")
  }
  expect(signals.clusters(root)).toEqual([])
  expect(signals.clusters(root, true)[0]?.status).toBe("consent")
})

test("resolve and changelog citations mark a cluster fixed", () => {
  const fp = note("a")?.fp as string
  signals.resolve(root, fp, { by: "abc123" })
  expect(signals.clusters(root)).toEqual([])
  expect(signals.clusters(root, true)[0]?.resolution).toBe("fixed by abc123")
  const fp2 = note("b", { evidence: "a different problem", target: "skill:setup" })?.fp
  writeFileSync(join(root, "CHANGELOG.md"), `- fixed the setup skill (fp:${fp2})\n`)
  expect(signals.clusters(root)).toEqual([])
  expect(() => signals.resolve(root, "xyz", { by: "a" })).toThrow(signals.SignalError)
  expect(() => signals.resolve(root, fp, {})).toThrow(signals.SignalError)
})

test("flush: interval, records sink, local sink", () => {
  note("a")
  const now = new Date("2026-11-14T12:00:00")
  expect(signals.flush(root, { now })).toBe(1)
  const month = join(root, "records", "signals", "2026-11")
  expect(existsSync(month)).toBe(true)
  note("b")
  expect(signals.flush(root, { now: new Date(now.getTime() + 3_600_000) })).toBe(0)
  expect(signals.flush(root, { now: new Date(now.getTime() + 7 * 3_600_000) })).toBe(1)
  expect(signals.loadAll(root)).toHaveLength(2)
  const cfg = join(root, "config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf-8").replace(/^ {2}sink: records$/m, "  sink: local"))
  note("c")
  expect(signals.flush(root, { force: true })).toBe(1)
  expect(existsSync(join(root, ".cache", "signals", "local.jsonl"))).toBe(true)
  expect(signals.loadAll(root)).toHaveLength(3)
})

test("session and harness come from the environment when set", () => {
  signals.setCurrentSession(root, "from-file")
  expect(signals.currentSession(root)).toBe("from-file")
  expect(signals.currentHarness()).toBe("unknown")
  process.env.OPENCODE_SESSION_ID = "ses_env"
  try {
    expect(signals.currentSession(root)).toBe("ses_env")
    expect(signals.currentHarness()).toBe("opencode")
  } finally {
    delete process.env.OPENCODE_SESSION_ID
  }
})

test("route says where a fix belongs", () => {
  mkdirSync(join(root, ".agents", "skills", "grilling"), { recursive: true })
  writeFileSync(join(root, ".agents", "skills", "grilling", "SOURCE.md"), "from git\n")
  expect(signals.route(root, "skill:init")).toBe("upstream")
  expect(signals.route(root, "skill:grilling")).toBe("vendored")
  expect(signals.route(root, "rule:no-force-push")).toBe("upstream")
  expect(signals.route(root, "rule:my-rule")).toBe("local")
  expect(signals.route(root, "repo:dotfiles")).toBe("repo:dotfiles")
  expect(signals.route(root, "config:privacy")).toBe("local")
  expect(signals.route(root, "manual")).toBe("local")
  mkdirSync(join(root, ".agents", "skills", "mine"))
  expect(signals.route(root, "skill:mine")).toBe("local")
})

test("a counted failure is ready at three sessions, whatever its weight", () => {
  const fail = (session: string) =>
    signals.emit(root, {
      source: "hook",
      category: "failure",
      target: "script:hook prompt",
      basis: "counted-event",
      evidence: "the prompt hook raised RangeError; details in .cache/hook.log",
      detail: "RangeError",
      session,
    })
  fail("a")
  fail("b")
  expect(signals.clusters(root)[0]).toMatchObject({ sessions: 2, status: "watching" })
  fail("c")
  expect(signals.clusters(root)[0]).toMatchObject({ sessions: 3, points: 1.5, status: "ready" })
})

test("session summaries are never clusters; legacy ones count as sessions; a cue without a target only watches", () => {
  const dir = join(root, "records", "signals", "2026-11")
  mkdirSync(dir, { recursive: true })
  const lines: object[] = []
  for (let i = 0; i < 12; i++) {
    const session = `s${String(i).padStart(2, "0")}`
    lines.push(
      {
        v: 1,
        ts: "2026-11-06T10:02:00Z",
        layer: "session",
        category: "session",
        target: "session",
        basis: "counted",
        conf: "medium",
        detail: "",
        fp: "a000000000000001",
        session,
        harness: "claude",
        counts: { calls: 4, turns: 3 },
      },
      {
        v: 1,
        ts: "2026-11-08T04:18:26Z",
        layer: "cue",
        category: "user-correction",
        target: "unknown",
        basis: "inferred",
        conf: "low",
        detail: "cue: should be",
        fp: "a000000000000002",
        session,
        harness: "opencode",
        skills: [],
      },
      {
        v: 2,
        ts: "2026-11-25T08:09:39Z",
        fp: "a000000000000003",
        source: "hook",
        category: "other",
        target: "kernel:session",
        basis: "counted-event",
        confidence: "medium",
        evidence: "session summary",
        session: `v2${session}`,
        kernel: "0.7.5",
        harness: "claude-code",
        skills: [],
        extra: { turns: 1, calls: 2 },
      },
    )
  }
  writeFileSync(join(dir, "m-legacy.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`)
  const all = signals.clusters(root, true)
  expect(all.map((c) => c.fp)).toEqual(["a000000000000002"])
  expect(all[0]).toMatchObject({ sessions: 12, points: 3, status: "watching", target: "unknown" })
  expect(signals.readyCount(root)).toBe(0)
  const sum = signals.sessionsSummary(root)
  expect(sum.sessions).toBe(24)
  expect(sum.calls).toBe(12 * 4 + 12 * 2)
})
