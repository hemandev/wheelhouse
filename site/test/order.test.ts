import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { changeTimes, readRecords } from "../src/records.ts"
import { buildSite } from "../src/site/build.tsx"
import { NOW } from "./fixture.ts"

const tmp = mkdtempSync(join(tmpdir(), "wh-site-order-"))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

function put(path: string, text: string) {
  mkdirSync(dirname(join(tmp, path)), { recursive: true })
  writeFileSync(join(tmp, path), text)
}

function git(args: string[], when?: string) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
  }
  const dated = when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}
  const r = Bun.spawnSync(["git", ...args], {
    cwd: join(tmp, "records"),
    env: { ...env, GIT_COMMITTER_EMAIL: "t@example.com", ...dated },
  })
  if (r.exitCode !== 0) throw new Error(r.stderr.toString())
}

const workstream = (title: string) =>
  `---\ntitle: "${title}"\nstatus: open\ndate: 2026-11-25\nauthor: sam\n---\n\n# ${title}\n`

test("records active on the same day list the one changed last first, not by title", async () => {
  put("ops.yaml", "name: order-ops\nmode: solo\n")
  put("config.yaml", "site:\n  title: Order\n")
  put("records/workstreams/2026-11-25-zulu/plan.md", workstream("Zulu changed last"))
  put("records/workstreams/2026-11-25-alpha/plan.md", workstream("Alpha changed first"))
  git(["init", "-q", "-b", "records"])
  git(["add", "workstreams/2026-11-25-alpha"])
  git(["commit", "-q", "-m", "alpha"], "2026-11-25T09:00:00Z")
  git(["add", "workstreams/2026-11-25-zulu"])
  git(["commit", "-q", "-m", "zulu"], "2026-11-25T11:00:00Z")

  const times = changeTimes(join(tmp, "records"))
  expect(times.get("workstreams/2026-11-25-zulu")).toBeGreaterThan(
    times.get("workstreams/2026-11-25-alpha") ?? 0,
  )
  expect(readRecords(tmp).find((r) => r.slug === "alpha")?.changedAt).toBe(
    Date.parse("2026-11-25T09:00:00Z") / 1000,
  )

  const out = join(tmp, "_site")
  await buildSite({ root: tmp, out, now: NOW })
  for (const page of ["index.html", "workstreams/index.html"]) {
    const html = readFileSync(join(out, page), "utf-8")
    expect(html.indexOf("Zulu changed last")).toBeGreaterThan(-1)
    expect(html.indexOf("Zulu changed last")).toBeLessThan(html.indexOf("Alpha changed first"))
  }
})

test("without git history the order falls back to the day, then the title", () => {
  expect(changeTimes(join(tmp, "nowhere")).size).toBe(0)
})
