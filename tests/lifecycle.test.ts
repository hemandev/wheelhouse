import { expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as hook from "../src/lib/hook.ts"
import * as lifecycle from "../src/lib/lifecycle.ts"
import * as records from "../src/lib/records.ts"
import { makeOps, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()

/** Move every date in a record's front matter (main file and sessions) back by `days`. */
function age(r: records.Rec, days: number) {
  const old = records.localDate(new Date(Date.now() - days * 86_400_000))
  for (const f of [r.main, ...r.sessions()])
    writeFileSync(f, readFileSync(f, "utf-8").replace(/^date: .*$/m, `date: ${old}`))
}

function setLocal(root: string, yaml: string) {
  write(join(root, "config.local.yaml"), yaml)
}

const tick = (r: records.Rec, plan: string) =>
  writeFileSync(r.main, readFileSync(r.main, "utf-8").replace("- [ ] \n", plan))

test("ticket, links and authors in front matter", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk full")
  await records.create(root, "workstream", "fix-disk", "Fix the disk", {
    ticket: "OPS-12",
    links: ["disk-full"],
    share: true,
  })
  const w = records.find(root, "fix-disk")
  expect(w.ticket).toBe("OPS-12")
  expect(w.links).toEqual([`investigations/${records.find(root, "disk-full").name}`])
  expect(w.linksTo(records.find(root, "disk-full"))).toBe(true)
  expect(records.create(root, "workstream", "x-y-z", "X", { links: ["nope"] })).rejects.toThrow("--link")
  // Older records: jira: and investigations: and authors: still count.
  writeFileSync(
    w.main,
    readFileSync(w.main, "utf-8").replace("ticket: OPS-12", "jira: OPS-7\nauthors: [sam, Ana Lopes]"),
  )
  const again = records.find(root, "fix-disk")
  expect(again.ticket).toBe("OPS-7")
  expect(again.authors()).toEqual(expect.arrayContaining(["sam", "ana-lopes", "test"]))
})

test("archive with a note; a new session reopens it", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "disk-full", "Disk full")
  records.setStatus(records.find(root, "disk-full"), "archived", undefined, { note: "went quiet" })
  const r = records.find(root, "disk-full")
  expect(r.status).toBe("archived")
  expect(String(r.meta.archived)).toContain(": went quiet")
  await records.addSession(root, r, "back at it")
  const back = records.find(root, "disk-full")
  expect(back.status).toBe("open")
  expect(back.meta.reopened).toBe(records.localDate())
  // A record the user closed stays closed when someone adds a session.
  records.setStatus(back, "done", "fixed")
  await records.addSession(root, records.find(root, "disk-full"), "afterthought")
  expect(records.find(root, "disk-full").status).toBe("done")
})

test("looks finished: ticked Plan, merged pull requests, a done ticket, a done workstream", async () => {
  const root = await makeOps(tmp.dir)
  const cfg = () => new Ops(root)
  await records.create(root, "workstream", "ticked", "All ticked")
  tick(records.find(root, "ticked"), "- [x] one\n- [x] two\n")
  age(records.find(root, "ticked"), 5)
  expect((await lifecycle.check(root, cfg(), records.find(root, "ticked"))).why).toContain(
    "every Plan item is ticked",
  )
  await records.create(root, "workstream", "fresh", "Ticked today")
  tick(records.find(root, "fresh"), "- [x] one\n")
  expect((await lifecycle.check(root, cfg(), records.find(root, "fresh"))).finished).toBe(false)

  await records.create(root, "workstream", "with-prs", "With PRs")
  const prs = records.find(root, "with-prs")
  tick(
    prs,
    "- [x] build\n- [ ] announce\n\nhttps://github.com/acme/app/pull/12 and https://github.com/acme/app/pull/13\n",
  )
  const previous: lifecycle.Health = {
    finished: false,
    why: "",
    at: "",
    prs: [
      { url: "https://github.com/acme/app/pull/12", state: "merged" },
      { url: "https://github.com/acme/app/pull/13", state: "closed" },
    ],
  }
  const h = await lifecycle.check(root, cfg(), records.find(root, "with-prs"), { previous })
  expect(h.finished).toBe(true)
  expect(h.why).toContain("merged or closed; 1 Plan item(s) left")
  previous.prs = [
    { url: "https://github.com/acme/app/pull/12", state: "open" },
    ...(previous.prs ?? []).slice(1),
  ]
  expect((await lifecycle.check(root, cfg(), records.find(root, "with-prs"), { previous })).finished).toBe(
    false,
  )

  setLocal(root, "records:\n  ticket_done: test {ticket} = DONE-1\n")
  await records.create(root, "investigation", "done-ticket", "Done ticket", { ticket: "DONE-1" })
  await records.create(root, "investigation", "open-ticket", "Open ticket", { ticket: "OPEN-2" })
  expect((await lifecycle.check(root, cfg(), records.find(root, "done-ticket"), { online: true })).why).toBe(
    "DONE-1 is done",
  )
  expect(
    (await lifecycle.check(root, cfg(), records.find(root, "open-ticket"), { online: true })).finished,
  ).toBe(false)

  await records.create(root, "investigation", "why-slow", "Why slow")
  await records.create(root, "workstream", "make-fast", "Make it fast", { links: ["why-slow"] })
  records.setStatus(records.find(root, "make-fast"), "done")
  expect((await lifecycle.check(root, cfg(), records.find(root, "why-slow"))).why).toContain("make-fast")
})

test("auto_close on: your finished records close with an Outcome to draft; teammates' and snoozed ones stay", async () => {
  const root = await makeOps(tmp.dir, { mode: "team" })
  setLocal(root, "me:\n  handle: test\nrecords:\n  auto_close: on\n")
  for (const slug of ["mine-done", "theirs-done", "kept-done"]) {
    await records.create(root, "workstream", slug, slug)
    tick(records.find(root, slug), "- [x] all\n")
  }
  await records.addSession(root, records.find(root, "theirs-done"), "took over", "bo")
  for (const slug of ["mine-done", "theirs-done", "kept-done"]) age(records.find(root, slug), 5)
  lifecycle.snooze(root, records.find(root, "kept-done"), 14)
  await lifecycle.refresh(root, new Ops(root))
  const auto = await lifecycle.applyAuto(root, new Ops(root))
  expect(auto.closed).toEqual(["mine-done"])
  const closed = records.find(root, "mine-done")
  expect(closed.status).toBe("done")
  expect(closed.meta.outcome).toBe("pending")
  expect(String(closed.meta.closed)).toContain("closed automatically")
  expect(records.find(root, "theirs-done").status).toBe("open")
  expect(records.find(root, "kept-done").status).toBe("open")

  const brief = await hook.brief(root)
  expect(brief).toContain("Outcome still to write")
  expect(brief).toContain("mine-done")

  // A new session reopens a record that closed itself.
  await records.addSession(root, closed, "one more thing")
  expect(records.find(root, "mine-done").status).toBe("open")
})

test("auto_close suggest (default): finished records are listed, not closed; off: not even listed", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "workstream", "all-ticked", "All ticked")
  tick(records.find(root, "all-ticked"), "- [x] done\n")
  age(records.find(root, "all-ticked"), 4)
  await lifecycle.refresh(root, new Ops(root))
  expect((await lifecycle.applyAuto(root, new Ops(root))).closed).toEqual([])
  expect(await hook.brief(root)).toContain("all-ticked: every Plan item is ticked")
  setLocal(root, "records:\n  auto_close: off\n")
  expect(await hook.brief(root)).not.toContain("Looks finished")
})

test("archive_after_days: your quiet open records are archived; paused ones and teammates' are not", async () => {
  const root = await makeOps(tmp.dir, { mode: "team" })
  setLocal(root, "me:\n  handle: test\nrecords:\n  archive_after_days: 30\n")
  for (const slug of ["old-mine", "old-paused", "old-theirs", "new-mine"])
    await records.create(root, "investigation", slug, slug)
  await records.addSession(root, records.find(root, "old-theirs"), "theirs now", "bo")
  records.setStatus(records.find(root, "old-paused"), "paused")
  for (const slug of ["old-mine", "old-paused", "old-theirs"]) age(records.find(root, slug), 40)
  const auto = await lifecycle.applyAuto(root, new Ops(root))
  expect(auto.archived).toEqual(["old-mine"])
  expect(String(records.find(root, "old-mine").meta.archived)).toContain("archived automatically")
  expect(await hook.brief(root)).toContain("Archived this week (a new session reopens one): old-mine")
  // Off by default.
  setLocal(root, "me:\n  handle: test\n")
  await records.create(root, "investigation", "another-old", "another")
  age(records.find(root, "another-old"), 90)
  expect((await lifecycle.applyAuto(root, new Ops(root))).archived).toEqual([])
})

test("the brief: paused and snoozed records are not quiet, owners shown, tidy offered at most weekly", async () => {
  const root = await makeOps(tmp.dir, { mode: "team" })
  setLocal(root, "me:\n  handle: test\n")
  for (const slug of ["quiet-one", "paused-one", "snoozed-one", "their-one"])
    await records.create(root, "investigation", slug, slug)
  records.setStatus(records.find(root, "paused-one"), "paused")
  await records.addSession(root, records.find(root, "their-one"), "mine now", "bo")
  for (const slug of ["quiet-one", "paused-one", "snoozed-one", "their-one"])
    age(records.find(root, slug), 20)
  lifecycle.snooze(root, records.find(root, "snoozed-one"), 14)
  const first = await hook.brief(root)
  expect(first).toMatch(/Quiet for 14\+ days: .*quiet-one \(20d\)/)
  expect(first).toContain("their-one (bo, 20d)")
  expect(first).not.toContain("paused-one (")
  expect(first).not.toContain("snoozed-one (")
  expect(first).toContain('Offer "tidy my records"')
  expect(await hook.brief(root)).not.toContain('Offer "tidy my records"')

  // tidy: only your own, snoozed ones left out, finished ones suggested for closing.
  const items = records.tidy(root, 14, new Date(), {
    me: "test",
    snoozed: (r) => lifecycle.snoozed(root, r),
    finished: { [records.find(root, "paused-one").key]: "its ticket is done" },
  })
  expect(items.map((i) => `${i.record.slug}:${i.suggestion}`).toSorted()).toEqual([
    "paused-one:close",
    "quiet-one:park",
  ])
})
