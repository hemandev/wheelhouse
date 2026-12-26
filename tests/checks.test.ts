import { beforeEach, expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { splitHandoff } from "../src/lib/checks.ts"
import * as hook from "../src/lib/hook.ts"
import * as records from "../src/lib/records.ts"
import * as signals from "../src/lib/signals.ts"
import { commitAll, makeOps, useTmp } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
  await commitAll(root, "init")
})

const run = (event: string, payload: hook.Payload) => hook.handle(event, payload, root)
const edit = (sid: string, file: string) =>
  run("post-tool", { session_id: sid, cwd: root, tool: "edit", input: { filePath: file }, exit: 0 })
const checksFiled = () => signals.loadAll(root).filter((s) => s.source === "check")

test("splitHandoff", () => {
  expect(splitHandoff("Next: ship it\n\nOnly on this machine: none")).toEqual({
    next: "ship it",
    only: "none",
  })
  expect(splitHandoff("Next:\n\nOnly on this machine:\n")).toEqual({ next: "", only: "" })
  expect(splitHandoff("- **Next:** review\n- **Only on this machine:**\n  - wt/x dirty")).toEqual({
    next: "review",
    only: "- wt/x dirty",
  })
  expect(splitHandoff("Next: review the PR").only).toBe("")
})

test("stop: a Hand-off without Only on this machine, Where it stands left behind, a temp path", async () => {
  await run("session-start", { session_id: "s1", cwd: root })
  await records.create(root, "investigation", "slow-disk", "Slow disk")
  await run("stop", { session_id: "s1", cwd: root })
  hook.popNotes(root)
  const session = records.find(root, "slow-disk").sessions()[0] as string
  const text = readFileSync(session, "utf-8")
  writeFileSync(
    session,
    text
      .replace("Next:\n", "Next: run the benchmark again\n")
      .replace("## Checked and found\n", "## Checked and found\n\nOutput in /tmp/bench/out.txt\n"),
  )
  await edit("s1", session)
  await run("stop", { session_id: "s1", cwd: root })
  const notes = hook.popNotes(root).join("\n")
  expect(notes).toContain('not what is "Only on this machine"')
  expect(notes).toContain('"Where it stands"')
  expect(notes).toContain("temp folder")
  expect(
    checksFiled()
      .map((s) => s.target)
      .toSorted(),
  ).toEqual(["record:handoff", "record:where"])
  // Once per session; the temp path still there a turn later is filed.
  await run("stop", { session_id: "s1", cwd: root })
  expect(hook.popNotes(root).join("\n")).not.toContain("Only on this machine")
  expect(
    checksFiled()
      .map((s) => s.target)
      .toSorted(),
  ).toEqual(["record:evidence", "record:handoff", "record:where"])
  expect(checksFiled().every((s) => !s.evidence.includes("slow-disk"))).toBe(true)
})

test("stop: a Plan change with nothing under Changes; a tick is not a change", async () => {
  await run("session-start", { session_id: "s2", cwd: root })
  await records.create(root, "workstream", "nas", "Move to the NAS")
  const ws = records.find(root, "nas")
  writeFileSync(ws.main, readFileSync(ws.main, "utf-8").replace("- [ ] \n", "- [ ] copy the data\n"))
  await edit("s2", ws.main)
  await run("stop", { session_id: "s2", cwd: root })
  hook.popNotes(root)
  const filedBefore = checksFiled().filter((s) => s.target === "record:changes").length
  // A tick only.
  writeFileSync(ws.main, readFileSync(ws.main, "utf-8").replace("- [ ] copy the data", "- [x] copy the data"))
  await run("stop", { session_id: "s2", cwd: root })
  expect(hook.popNotes(root).join("\n")).not.toContain("under Changes")
  // A new Plan item without a Changes line.
  writeFileSync(
    ws.main,
    readFileSync(ws.main, "utf-8").replace("- [x] copy the data", "- [x] copy the data\n- [ ] switch over"),
  )
  await run("stop", { session_id: "s2", cwd: root })
  expect(hook.popNotes(root).join("\n")).toContain("nothing new under Changes")
  expect(checksFiled().filter((s) => s.target === "record:changes").length).toBe(filedBefore + 1)
})

test("session line: one per session, the latest kept; it is the denominator, never a cluster", async () => {
  await run("session-start", { session_id: "s3", cwd: root, harness: "opencode" })
  await run("post-tool", { session_id: "s3", cwd: root, tool: "bash", input: { command: "ls" }, exit: 0 })
  await run("post-tool", { session_id: "s3", cwd: root, tool: "bash", input: { command: "false" }, exit: 1 })
  await run("stop", { session_id: "s3", cwd: root, harness: "opencode" })
  await run("post-tool", { session_id: "s3", cwd: root, tool: "read", input: { filePath: "x" }, exit: 0 })
  await run("stop", { session_id: "s3", cwd: root, harness: "opencode" })
  signals.flush(root, { force: true })
  const lines = signals.loadAll(root, { sessions: true }).filter((s) => s.source === "session")
  // Pending had one per turn; the flush kept the latest.
  expect(lines).toHaveLength(1)
  expect(lines[0]?.extra).toMatchObject({ turns: 2, calls: 3, failures: 1 })
  expect(signals.sessionsSummary(root)).toMatchObject({ sessions: 1, turns: 2, calls: 3, failures: 1 })
  expect(signals.clusters(root, true).some((c) => c.target === "kernel:session")).toBe(false)
})

test("consent: no more than two asks in one session, and nothing declined", () => {
  const g = (session: string, verdict: string) =>
    signals.emit(root, {
      source: "hook",
      category: "guard",
      target: "rule:wt-push",
      basis: "counted-event",
      evidence: "rule wt-push asked",
      session,
      verdict,
      detail: "",
    })
  for (const v of ["ask", "approved", "ask", "approved"]) g("a", v)
  expect(signals.clusters(root, true)[0]?.status).toBe("consent")
  for (const v of ["ask", "approved"]) g("a", v)
  expect(signals.clusters(root, true)[0]?.status).not.toBe("consent")
  signals.redact(root, signals.loadAll(root)[0]?.fp as string)
  for (const v of ["ask", "declined", "ask", "approved", "ask", "approved"]) g(v === "ask" ? "b" : "b", v)
  expect(signals.clusters(root, true)[0]?.status).not.toBe("consent")
})
