import { expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import * as hook from "../src/lib/hook.ts"
import * as records from "../src/lib/records.ts"
import * as sharing from "../src/lib/sharing.ts"
import { commitAll, makeOps, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()

test("match reads the Plan, Context and latest Hand-off, weighs rare words, and a ticket key wins", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk fills up overnight")
  await records.create(root, "workstream", "nas-move", "Move photos", { ticket: "OPS-12" })
  await records.create(root, "workstream", "printer", "Printer setup")
  const nas = records.find(root, "nas-move")
  writeFileSync(
    nas.main,
    readFileSync(nas.main, "utf-8").replace("- [ ] \n", "- [ ] rsync the immich library\n"),
  )
  const s = nas.sessions()[0] as string
  writeFileSync(s, readFileSync(s, "utf-8").replace("Next:\n", "Next: verify checksums on the synology\n"))

  expect(records.match(root, "how is the immich rsync going?").map((r) => r.slug)).toEqual(["nas-move"])
  expect(records.match(root, "synology checksums failed").map((r) => r.slug)).toEqual(["nas-move"])
  expect(records.match(root, "OPS-12 again").map((r) => r.slug)[0]).toBe("nas-move")
  expect(records.match(root, "please check the thing")).toEqual([])

  // Done and archived records still match, a little weaker; the hint says what reopening means.
  records.setStatus(records.find(root, "disk-full"), "archived")
  expect(records.match(root, "disk fills up again overnight").map((r) => r.slug)).toEqual(["disk-full"])
  const r = await hook.handle(
    "prompt",
    { session_id: "p", cwd: root, prompt: "disk fills up again overnight" },
    root,
  )
  expect(String(r.context)).toContain("[archived: a new session reopens it]")
})

test("lint: template text, evidence named as code (--fix links it), missing links, unmentioned evidence", async () => {
  const root = await makeOps(tmp.dir)
  const { dir } = await records.create(root, "investigation", "disk-full", "Disk full")
  const r = records.find(root, "disk-full")
  write(join(dir, "evidence", "df.txt"), "100%\n")
  write(join(dir, "evidence", "orphan.csv"), "a,b\n")
  const s1 = r.sessions()[0] as string
  writeFileSync(
    s1,
    readFileSync(s1, "utf-8")
      .replace(
        "## Checked and found\n",
        "## Checked and found\n\nSee `../evidence/df.txt` and [the graph](../evidence/graph.png).\n",
      )
      .replace("Next:\n", "Next:\n\n")
      .replace("Only on this machine:\n", "Only on this machine: none\n"),
  )
  await records.addSession(root, r, "second")
  const msgs = records.lint(records.find(root, "disk-full")).map((p) => `${p.file}: ${p.message}`)
  expect(msgs.some((m) => m.includes("names ../evidence/df.txt as code"))).toBe(true)
  expect(msgs.some((m) => m.includes("links to ../evidence/graph.png, which does not exist"))).toBe(true)
  expect(msgs.some((m) => m.startsWith("evidence/orphan.csv: nothing in the record mentions it"))).toBe(true)
  expect(msgs.some((m) => m.includes("'Next:' is empty"))).toBe(true)
  expect(msgs.some((m) => m.includes("template's placeholder text"))).toBe(true)
  expect(msgs.some((m) => m.startsWith("evidence/df.txt"))).toBe(false)

  expect(records.fixEvidenceLinks(records.find(root, "disk-full"))).toBe(1)
  expect(readFileSync(s1, "utf-8")).toContain("[`evidence/df.txt`](../evidence/df.txt)")
  expect(records.lint(records.find(root, "disk-full")).some((p) => p.message.includes("as code"))).toBe(false)
  expect(records.evidenceLinks(records.find(root, "disk-full"))).toEqual([
    "- [df.txt](evidence/df.txt)",
    "- [orphan.csv](evidence/orphan.csv)",
  ])
  expect(records.evidenceLinks(records.find(root, "disk-full"), true)[0]).toBe(
    "- [df.txt](../evidence/df.txt)",
  )
})

test("a new record is not flagged for its template text", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "workstream", "fresh", "Fresh")
  expect(records.lint(records.find(root, "fresh")).some((p) => p.message.includes("template"))).toBe(false)
})

test("urgent: a new record, a new session, a status change go now; a small edit waits", async () => {
  const origin = join(tmp.dir, "origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", origin], tmp.dir)
  const root = await makeOps(tmp.dir)
  await commitAll(root, "init")
  await git.run(["remote", "add", "origin", origin], root)
  await records.create(root, "investigation", "disk-full", "Disk full", { share: true })
  await sharing.autosave(root)
  // No origin branch yet.
  expect(await sharing.urgent(root)).toBe(true)
  await sharing.push(root)
  const r = records.find(root, "disk-full")
  writeFileSync(r.main, readFileSync(r.main, "utf-8").replace("Just opened.", "Log rotation is off."))
  await sharing.autosave(root)
  expect(await sharing.urgent(root)).toBe(false)
  await records.addSession(root, r, "logs")
  await sharing.autosave(root)
  expect(await sharing.urgent(root)).toBe(true)
  await sharing.push(root)
  records.setStatus(records.find(root, "disk-full"), "paused")
  await sharing.autosave(root)
  expect(await sharing.urgent(root)).toBe(true)
})
