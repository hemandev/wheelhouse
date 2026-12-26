import { beforeEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as records from "../src/lib/records.ts"
import { redactText } from "../src/lib/scan.ts"
import * as signals from "../src/lib/signals.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

test("scrub: handles and phone numbers go; npm scopes, dates and versions stay", () => {
  expect(signals.scrub("asked @sam-lee and me@corp.io about @types/node 2026-11-19 v1.2.3")).toBe(
    "asked [handle] and [email] about @types/node 2026-11-19 v1.2.3",
  )
  expect(signals.scrub("call +44 20 7946 0958 or (555) 123-4567 or 555-123-4567")).toBe(
    "call [phone] or [phone] or [phone]",
  )
  expect(signals.scrub("exited 127 after 30000 ms on line 1234567")).toBe(
    "exited 127 after 30000 ms on line 1234567",
  )
})

test("a private record's name never reaches a signal", async () => {
  await records.create(root, "investigation", "acquisition-plan", "Secret plan", { share: false })
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  const rec = signals.emit(root, {
    source: "check",
    category: "record",
    target: "record:session-file",
    basis: "counted-event",
    evidence: "acquisition-plan and disk-full were written without a session file",
  })
  expect(rec?.evidence).toBe("[private record] and disk-full were written without a session file")
})

test("tombstones: your own lines of a cluster are replaced, here and in your published file", () => {
  const e = (session: string) =>
    signals.emit(root, {
      source: "agent",
      category: "instruction-gap",
      target: "skill:init",
      basis: "inferred",
      evidence: "said something it should not have",
      session,
    })
  const fp = e("s1")?.fp as string
  signals.flush(root, { force: true })
  const myFile = (signals.loadAll(root)[0]?.src ?? "").split("/")[1] as string
  e("s2")
  // Someone else's line in the same cluster stays: theirs to redact.
  const month = readdirMonth()
  write(join(month, "m-other.jsonl"), `${JSON.stringify({ ...signals.loadAll(root)[0], src: undefined })}\n`)
  expect(signals.redact(root, fp)).toBe(2)
  const left = signals.loadAll(root)
  expect(left).toHaveLength(1)
  expect(left[0]?.src).toContain("m-other")
  const mine = readFileSync(join(month, myFile), "utf-8")
  expect(mine).toContain('"redacted":true')
  expect(mine).not.toContain("should not")
  expect(() => signals.redact(root, "nope")).toThrow(signals.SignalError)
})

function readdirMonth(): string {
  const now = new Date()
  return join(
    root,
    "records",
    "signals",
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
  )
}

test("redactText and wh redact keep the text and replace what the scan flags", async () => {
  const text = `token ghp_${"a".repeat(36)} here\nmail ana@outside.com and bo@corp.io\nAcme deal\nkept ghp_${"b".repeat(36)} pii:allow`
  const out = redactText(text, { neverMention: ["acme"], internalDomains: ["corp.io"] })
  expect(out.text).toBe(
    `token <removed github-token> here\nmail <email> and bo@corp.io\n[redacted] deal\nkept ghp_${"b".repeat(36)} pii:allow`,
  )
  expect(out.count).toBe(3)
  write(join(root, "config.local.yaml"), "privacy:\n  never_mention: [acme]\n")
  const p = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), "redact"], {
    cwd: root,
    stdin: new Blob([text]),
    stdout: "pipe",
    env: { ...process.env, WHEELHOUSE_ROOT: root, WHEELHOUSE_NO_SYNC: "1" },
  })
  const got = await new Response(p.stdout).text()
  expect(await p.exited).toBe(0)
  expect(got).toContain("<removed github-token>")
  expect(got).toContain("[redacted] deal")
  expect(got).toContain("<email> and <email>")
})
