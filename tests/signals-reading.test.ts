import { beforeEach, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as records from "../src/lib/records.ts"
import * as signals from "../src/lib/signals.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

/** Lines as a teammate's machine would have written them, straight into the records sink. */
function lines(file: string, items: Record<string, unknown>[]) {
  const f = join(root, "records", "signals", "2026-11", file)
  mkdirSync(join(root, "records", "signals", "2026-11"), { recursive: true })
  writeFileSync(f, `${items.map((i) => JSON.stringify(i)).join("\n")}\n`)
}

const line = (o: Record<string, unknown>) => ({
  v: 2,
  ts: "2026-11-10T10:00:00Z",
  source: "probe",
  category: "failure",
  target: "script:scripts/collect.sh",
  basis: "counted-event",
  confidence: "medium",
  evidence: "collect.sh: the chat source timed out",
  session: null,
  kernel: "0.5.0",
  harness: "unknown",
  skills: [],
  ...o,
  fp:
    o.fp ??
    signals.fingerprint("failure", "script:scripts/collect.sh", "collect.sh: the chat source timed out"),
})

test("emit: new sources, categories and targets; extra facts cleaned; emitQuiet never throws", () => {
  const rec = signals.emit(root, {
    source: "probe",
    category: "performance",
    target: "tool:read",
    basis: "counted-event",
    evidence: "a file read whole three times",
    extra: { size_kb: 120, model: "big-model", "Bad Key": 1, nested: { a: 1 }, where: "/tmp/x/y" },
  })
  expect(rec).toMatchObject({
    v: 2,
    source: "probe",
    extra: { size_kb: 120, model: "big-model", where: "[temp-path]" },
  })
  for (const target of ["harness:permissions", "file:docs/x.md"])
    expect(
      signals.emit(root, { source: "check", category: "race", target, basis: "inferred", evidence: "x" }),
    ).not.toBeNull()
  expect(() =>
    signals.emit(root, {
      source: "nope" as never,
      category: "race",
      target: "tool:x",
      basis: "inferred",
      evidence: "x",
    }),
  ).toThrow(signals.SignalError)
  expect(
    signals.emitQuiet(root, {
      source: "probe",
      category: "nope",
      target: "tool:x",
      basis: "inferred",
      evidence: "x",
    }),
  ).toBeNull()
})

test("wh signal emit is silent and exits 0, even on bad input", async () => {
  const run = async (...args: string[]) => {
    const p = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), "signal", "emit", ...args], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, WHEELHOUSE_NO_SYNC: "1", WHEELHOUSE_ROOT: root },
    })
    return {
      code: await p.exited,
      out: (await new Response(p.stdout).text()) + (await new Response(p.stderr).text()),
    }
  }
  expect(await run("--category", "nope", "--target", "x", "bad")).toEqual({ code: 0, out: "" })
  expect(
    await run(
      "--category",
      "race",
      "--target",
      "script:scripts/a.sh",
      "--extra",
      "waited_s=12,lock=a",
      "broke a lock",
    ),
  ).toEqual({
    code: 0,
    out: "",
  })
  const s = signals.loadAll(root).find((x) => x.category === "race")
  expect(s).toMatchObject({ source: "probe", basis: "counted-event", extra: { waited_s: 12, lock: "a" } })
})

test("scripts route by who owns them", () => {
  write(join(root, "scripts", "collect.sh"), "echo\n")
  mkdirSync(join(root, ".agents", "skills", "digest", "scripts"), { recursive: true })
  const lock = JSON.parse(readFileSync(join(root, "ops.lock"), "utf-8")).files as Record<
    string,
    { kind: string }
  >
  const managed = Object.keys(lock).find(
    (k) => lock[k]?.kind === "managed" && !k.startsWith(".agents/"),
  ) as string
  expect(signals.route(root, "script:wh record")).toBe("upstream")
  expect(signals.route(root, "script:hook stop")).toBe("upstream")
  expect(signals.route(root, "script:scripts/collect.sh exited 2")).toBe("local")
  expect(signals.route(root, "script:.agents/skills/digest/scripts/run.py")).toBe("local")
  expect(signals.route(root, "script:.agents/skills/investigate/scripts/x.sh")).toBe("upstream")
  expect(signals.route(root, `file:${managed}`)).toBe("upstream")
  expect(signals.route(root, "script:scripts/gone.sh")).toBe("unknown")
  expect(signals.route(root, "harness:permissions")).toBe("local")
})

test("lines without a session count once per file and day", () => {
  lines("m-a.jsonl", [
    line({ ts: "2026-11-10T10:00:00Z" }),
    line({ ts: "2026-11-10T10:05:00Z" }),
    line({ ts: "2026-11-10T11:00:00Z" }),
    line({ ts: "2026-11-11T09:00:00Z" }),
  ])
  const [c] = signals.clusters(root)
  expect(c).toMatchObject({ sessions: 2, n: 4, status: "watching" })
  lines("m-b.jsonl", [
    line({ ts: "2026-11-12T09:00:00Z" }),
    line({ ts: "2026-11-12T09:00:00Z", basis: "reproduced", confidence: "high" }),
  ])
  expect(signals.clusters(root)[0]).toMatchObject({ sessions: 3, status: "ready" })
})

test("fingerprints are recomputed when read; fixes and show find the old id", () => {
  lines("m-a.jsonl", [
    line({ fp: "0000000000000001" }),
    line({ fp: "0000000000000002", ts: "2026-11-11T09:00:00Z" }),
    line({ v: 1, fp: "00000000000000ff" }),
  ])
  const all = signals.loadAll(root)
  const now = signals.fingerprint(
    "failure",
    "script:scripts/collect.sh",
    "collect.sh: the chat source timed out",
  )
  expect(all.map((s) => s.fp)).toEqual([now, now, "00000000000000ff"])
  expect(all[0]?.fp_stored).toBe("0000000000000001")
  expect(signals.show(root, "0000000000000002")).toHaveLength(2)
  signals.resolve(root, "0000000000000001", { by: "abc1234" })
  expect(signals.clusters(root, true).find((c) => c.fp === now)).toMatchObject({
    status: "fixed",
    resolution: "fixed by abc1234",
  })
})

test("flush folds repeats into one line with n; clusters count n", () => {
  const e = () =>
    signals.emit(root, {
      source: "hook",
      category: "failure",
      target: "script:wh repos",
      basis: "counted-event",
      evidence: "wh repos exited 1",
      session: "s1",
    })
  e()
  e()
  e()
  expect(signals.flush(root, { force: true })).toBe(3)
  const files = signals.loadAll(root)
  expect(files).toHaveLength(1)
  expect(files[0]?.n).toBe(3)
  expect(files[0]?.last).toBeDefined()
  expect(signals.clusters(root)[0]).toMatchObject({ n: 3, sessions: 1 })
})

test("fixes cited in this repo's own changelogs; a workstream's signals: reserves a cluster", async () => {
  lines("m-a.jsonl", [
    line({}),
    line({ category: "instruction-gap", target: "skill:digest", evidence: "digest skipped a source" }),
  ])
  const [a, b] = signals.loadAll(root).map((s) => s.fp) as [string, string]
  write(join(root, "CHANGELOG.local.md"), `- collect.sh retries the chat source (fp:${a})\n`)
  expect(signals.resolved(root).get(a)).toBe("fixed here (CHANGELOG.local.md)")
  write(join(root, ".agents", "skills", "digest", "CHANGELOG.md"), `- fp:${b}\n`)
  expect(signals.resolved(root).get(b)).toContain("skill digest")
  write(join(root, "CHANGELOG.local.md"), "")
  write(join(root, ".agents", "CHANGELOG.md"), `## Resolved improvements\n\n- the hook retries (fp:${a})\n`)
  expect(signals.resolved(root).get(a)).toBe("fixed here (.agents/CHANGELOG.md)")
  write(join(root, ".agents", "CHANGELOG.md"), "")
  write(join(root, ".agents", "skills", "digest", "CHANGELOG.md"), "")
  await records.create(root, "workstream", "fix-collect", "Fix collect")
  const ws = records.find(root, "fix-collect")
  writeFileSync(
    ws.main,
    readFileSync(ws.main, "utf-8").replace("status: open", `status: open\nsignals: [${a}]`),
  )
  const c = signals.clusters(root).find((x) => x.fp === a)
  expect(c).toMatchObject({ status: "reserved", reservedBy: ws.key })
})

test("top filters, and what a person said ranks first", () => {
  lines("m-a.jsonl", [
    line({ ts: "2026-10-01T10:00:00Z", session: "s1" }),
    line({ ts: "2026-10-01T10:00:00Z", session: "s2" }),
    line({
      category: "user-correction",
      target: "skill:digest",
      evidence: "not that channel",
      basis: "user-correction",
      confidence: "high",
      session: "s3",
    }),
  ])
  const all = signals.clusters(root)
  expect(all.map((c) => c.category)).toEqual(["user-correction", "failure"])
  expect(signals.clusters(root, false, { since: "2026-11-01" }).map((c) => c.category)).toEqual([
    "user-correction",
  ])
  expect(signals.clusters(root, false, { target: "script:" }).map((c) => c.category)).toEqual(["failure"])
  expect(signals.clusters(root, false, { category: "user-correction" })).toHaveLength(1)
})

test("lines from an ops repo's older history: detail and suggestion read as evidence and suggest", () => {
  // Written by an ops repo's own signals.py before it moved onto wheelhouse: no `evidence`, a `detail` and a `suggestion`.
  lines("legacy.jsonl", [
    {
      v: 1,
      ts: "2026-11-04T05:20:32Z",
      category: "setup-friction",
      target: "script:doctor.sh",
      detail: "exit 2",
      suggestion: "say which tool is missing",
      fp: "fc9ebddee0000001",
      n: 1,
    },
  ])
  const [c] = signals.clusters(root, true)
  expect(c).toMatchObject({ evidence: "exit 2", suggest: "say which tool is missing" })
})
