import { expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as records from "../src/lib/records.ts"
import { makeOps, useTmp, write } from "./helpers.ts"

const tmp = useTmp()

test("create, add a session, set status", async () => {
  const root = await makeOps(tmp.dir)
  const { dir, session } = await records.create(
    root,
    "investigation",
    "jellyfin-stalls",
    "Jellyfin stalls at 2am",
    { summary: "Playback stops nightly" },
  )
  expect(readFileSync(join(dir, "investigation.md"), "utf-8")).toContain("## Where it stands")
  expect(session.split(/[\\/]/).pop()).toBe("01-test-start.md")
  let r = records.find(root, "jellyfin-stalls")
  expect(r.status).toBe("open")
  expect(r.meta.summary).toBe("Playback stops nightly")
  const s2 = await records.addSession(root, r, "Container logs")
  expect(s2.split(/[\\/]/).pop()).toBe("02-test-container-logs.md")
  records.setStatus(r, "done", "Backup job saturates the disk")
  r = records.find(root, "jellyfin-stalls")
  expect(r.status).toBe("done")
  expect(r.meta.summary).toBe("Backup job saturates the disk")
  expect(records.create(root, "investigation", "jellyfin-stalls", "again")).rejects.toThrow(
    records.RecordError,
  )
  expect(records.create(root, "investigation", "Bad Slug", "x")).rejects.toThrow(records.RecordError)
  expect(() => records.setStatus(r, "finished")).toThrow(records.RecordError)
  expect(() => records.find(root, "nope")).toThrow(records.RecordError)
})

test("next step and lint", async () => {
  const root = await makeOps(tmp.dir)
  const { session } = await records.create(root, "workstream", "nas-move", "Move to the new NAS")
  const r = records.find(root, "nas-move")
  expect(records.lint(r).some((p) => p.message.includes("Only on this machine"))).toBe(true)
  writeFileSync(
    session,
    readFileSync(session, "utf-8")
      .replace("Next:\n", "Next: copy the photo library\n")
      .replace("Only on this machine:\n", "Only on this machine: none\n"),
  )
  expect(r.nextStep()).toBe("Next: copy the photo library")
  expect(records.lint(r)).toEqual([])
  writeFileSync(session, `${readFileSync(session, "utf-8")}\nSee /tmp/out.txt\n`)
  expect(records.lint(r).some((p) => p.message.includes("temp folder"))).toBe(true)
})

test("lint: the bold Hand-off form, hand-written and duplicate session files", async () => {
  const root = await makeOps(tmp.dir)
  const { session } = await records.create(root, "workstream", "tv-app", "Install the TV app")
  const r = records.find(root, "tv-app")
  writeFileSync(
    session,
    readFileSync(session, "utf-8").replace("Only on this machine:\n", "- **Only on this machine:** none\n"),
  )
  expect(records.lint(r)).toEqual([])
  const dir = join(r.dir, "sessions")
  writeFileSync(
    join(dir, "01-install-setup.md"),
    "# Install setup\n\n## Hand-off\n\nOnly on this machine: none\n",
  )
  writeFileSync(join(dir, "notes.md"), "scratch\n")
  const messages = records.lint(r).map((p) => `${p.file}: ${p.message}`)
  expect(messages.some((m) => m.includes("session number 01 is used 2 times"))).toBe(true)
  expect(messages.some((m) => m.startsWith("sessions/01-install-setup.md: no front matter"))).toBe(true)
  expect(messages.some((m) => m.startsWith("sessions/notes.md: not named NN-"))).toBe(true)
})

test("match finds the record a prompt continues", async () => {
  const root = await makeOps(tmp.dir)
  await records.create(root, "investigation", "jellyfin-stalls", "Jellyfin playback stalls at night")
  await records.create(root, "workstream", "nas-move", "Move photos to the new NAS")
  expect(records.match(root, "jellyfin playback stalls again tonight").map((r) => r.slug)).toEqual([
    "jellyfin-stalls",
  ])
  expect(records.match(root, "install ripgrep")).toEqual([])
  expect(records.match(root, "continue nas-move").map((r) => r.slug)).toEqual(["nas-move"])
})

test("tidy suggests archive, park or close for quiet records", async () => {
  const root = await makeOps(tmp.dir)
  const old = (slug: string, kind: "investigation" | "workstream", date: string, body = "") => {
    const dir = join(root, "records", `${kind}s`, `${date}-${slug}`)
    write(
      join(dir, kind === "investigation" ? "investigation.md" : "plan.md"),
      `---\ntitle: ${slug}\nstatus: open\ndate: '${date}'\n---\n\n${body}`,
    )
    write(
      join(dir, "sessions", "01-start.md"),
      `---\ndate: '${date}'\n---\n\n## Hand-off\n\nOnly on this machine: none\n`,
    )
  }
  old("ancient", "investigation", "2026-01-01")
  old("recentish", "investigation", "2026-10-25")
  old("all-ticked", "workstream", "2026-09-01", "## Plan\n\n- [x] one\n- [x] two\n")
  await records.create(root, "investigation", "fresh", "Fresh one")
  const items = records.tidy(root, 14, new Date("2026-11-14T12:00:00"))
  const bySlug = Object.fromEntries(items.map((i) => [i.record.slug, i.suggestion]))
  expect(bySlug).toEqual({ ancient: "archive", "all-ticked": "close", recentish: "park" })
  expect(records.find(root, "ancient").daysIdle(new Date("2026-11-14T12:00:00"))).toBe(317)
})

test("recipes: a fourth kind, created and rendered, never matched or tidied", async () => {
  const root = await makeOps(tmp.dir)
  const { dir, session } = await records.create(root, "recipe", "alert-triage", "Triage overnight alerts", {
    summary: "Look at alerts since the last run",
  })
  expect(readFileSync(join(dir, "recipe.md"), "utf-8")).toContain("## Prompt")
  expect(session.split(/[\\/]/).pop()).toBe("01-test-start.md")
  expect(records.find(root, "alert-triage").kind).toBe("recipe")
  // A prompt is never routed to a recipe, and tidy leaves recipes alone.
  expect(records.match(root, "triage the overnight alerts")).toHaveLength(0)
  const snoozed = () => false
  expect(records.tidy(root, 0, new Date(), { snoozed }).some((t) => t.record.kind === "recipe")).toBe(false)
  expect(records.tidy(root, 0, new Date(), { snoozed }).some((t) => t.record.slug === "alert-triage")).toBe(
    false,
  )
})
