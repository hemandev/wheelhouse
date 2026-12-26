import { beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { join } from "node:path"
import { Ops } from "../src/lib/config.ts"
import * as git from "../src/lib/git.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as hook from "../src/lib/hook.ts"
import * as si from "../src/lib/skillindex.ts"
import * as wt from "../src/lib/worktrees.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()

const skillMd = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${name}\n`

const OBS =
  "Query, alert on and chart client (browser) telemetry in Grafana and ClickHouse. Use when someone asks how any client scenario or GraphQL operation is doing in production; wants a success rate, p95, failure reasons or error tracking numbers. Do NOT use for writing instrumentation code."
const ALERTS =
  'Create and edit Grafana alert rules as code: thresholds, routing, contact points. Use for "add a grafana alert", "tune an alert rule". Not for querying telemetry.'
const STUDIO =
  'Read the studio\'s telemetry: chat turns, session starts, provider errors, the warm pool. Use when a studio alert fires ("chat turns failed", "session startups failed").'

let root = ""
let local = ""
let remote = ""
let onRequest = ""

/** An ops repo steering: a path repo, a url repo that is mirrored, and an on-request url repo with no mirror. */
beforeEach(async () => {
  local = await makeRepo(tmp.dir, "local-app", {
    ".agents/skills/client-observability/SKILL.md": skillMd("client-observability", OBS),
    ".claude/skills/client-observability/SKILL.md": skillMd("client-observability", OBS),
    ".agents/skills/broken/SKILL.md": "no front matter\n",
  })
  const obsSrc = await makeRepo(tmp.dir, "obs-src", {
    "README.md": "# obs\n",
    ".agents/skills/grafana-alerts/SKILL.md": skillMd("grafana-alerts", ALERTS),
  })
  await commitAll(obsSrc, "first")
  remote = join(tmp.dir, "obs.git")
  await git.run(["clone", "-q", "--bare", obsSrc, remote], tmp.dir)
  const studioSrc = await makeRepo(tmp.dir, "studio-src", {
    "README.md": "# studio\n",
    ".agents/skills/studio-telemetry/SKILL.md": skillMd("studio-telemetry", STUDIO),
  })
  await commitAll(studioSrc, "first")
  onRequest = join(tmp.dir, "studio.git")
  await git.run(["clone", "-q", "--bare", studioSrc, onRequest], tmp.dir)
  // a partial clone of a local repo needs the server side to allow filters
  await git.run(["config", "uploadpack.allowFilter", "true"], onRequest)
  await git.run(["config", "uploadpack.allowAnySHA1InWant", "true"], onRequest)
  const url = (p: string) => `file://${p.replaceAll("\\", "/")}`
  root = await makeOps(tmp.dir, {
    repos:
      `repos:\n  app:\n    path: '${local.replaceAll("\\", "/")}'\n    about: the web app\n` +
      `  obs:\n    url: '${url(remote)}'\n    about: observability configs\n    standing: false\n` +
      `  studio:\n    url: '${url(onRequest)}'\n    about: the studio\n    clone: on-request\n    standing: false\n`,
  })
  await wt.ensureMirror(new Ops(root).repos.find((r) => r.name === "obs") as never)
})

test("front matter, trigger phrases and the do-not-use part", () => {
  expect(si.parseSkillText(skillMd("x", "Does X."), "x")).toEqual({ name: "x", description: "Does X." })
  expect(si.parseSkillText("no front matter", "x")).toBeNull()
  expect(si.phrases(ALERTS)).toEqual(["add a grafana alert", "tune an alert rule"])
  expect(si.splitAvoid(OBS).avoid).toStartWith("Do NOT use for")
  expect(si.words("Error-tracking alerts firing")).toEqual(["error-track", "error", "track", "alert", "fir"])
})

test("index: path and mirrored repos at once, on-request repos only with --fetch", async () => {
  const cfg = new Ops(root)
  const first = await si.refresh(root, cfg)
  expect(first.failed).toEqual([])
  const idx = si.readIndex(si.cacheFile(root))
  expect(idx?.repos.app?.from).toBe("path")
  // .agents and .claude copies count once; a skill without front matter is left out
  expect(idx?.repos.app?.skills.map((s) => s.name)).toEqual(["client-observability"])
  expect(idx?.repos.obs?.from).toBe("mirror")
  expect(idx?.repos.obs?.skills.map((s) => s.path)).toEqual([".agents/skills/grafana-alerts"])
  expect(idx?.repos.studio).toBeUndefined()
  expect(si.staleness(root, cfg).missing).toEqual(["studio"])

  const second = await si.refresh(root, cfg, { fetch: true })
  expect(second.added).toEqual(["studio"])
  const studio = si.readIndex(si.cacheFile(root))?.repos.studio
  expect(studio?.from).toBe("fetch")
  expect(studio?.skills[0]?.description).toContain("chat turns")
  expect(si.staleness(root, cfg).missing).toEqual([])
})

test("repos.local.yaml's repos are indexed too; a repo removed from the map is dropped", async () => {
  write(
    join(root, "repos.local.yaml"),
    `repos:\n  mine:\n    path: '${local.replaceAll("\\", "/")}'\n    about: my own\n`,
  )
  await si.refresh(root, new Ops(root), { fetch: true })
  expect(Object.keys(si.load(root)?.repos ?? {}).toSorted()).toEqual(["app", "mine", "obs", "studio"])
  write(join(root, "repos.local.yaml"), "")
  const r = await si.refresh(root, new Ops(root))
  expect(r.removed).toEqual(["mine"])
  expect(si.staleness(root, new Ops(root))).toEqual({ missing: [], extra: [] })
})

test("suggestions: the right skill for an alert, nothing for small talk, do-not-use counts against", async () => {
  const cfg = new Ops(root)
  await si.refresh(root, cfg, { fetch: true })
  const index = si.load(root)
  const top = (text: string) => si.suggest(index, text).map((s) => `${s.skill.repo}/${s.skill.name}`)
  expect(top("[Generic Webhook] 60% of shared chat turns failed in 30 minutes")[0]).toBe(
    "studio/studio-telemetry",
  )
  expect(top("what's the p95 and success rate for AuthFetchUser in production")[0]).toBe(
    "app/client-observability",
  )
  expect(top("please add a grafana alert when the error rate goes up")[0]).toBe("obs/grafana-alerts")
  expect(top("hello, how are you today")).toEqual([])
  // "instrumentation code" is what client-observability says it is not for
  expect(top("write instrumentation code for a new scenario")).not.toContain("app/client-observability")
})

test("the prompt hook adds likely skills, never the ops repo's own", async () => {
  const cfg = new Ops(root)
  await si.refresh(root, cfg, { fetch: true })
  const lines = hook.likelySkills(root, cfg, "studio alert: chat turns failed, provider errors", null)
  expect(lines[0]).toStartWith("Likely skills in your repos")
  expect(lines[1]).toContain("studio/studio-telemetry")
  // not mirrored and no worktree: the command that reads it
  expect(lines[1]).toContain("wh repos show studio .agents/skills/studio-telemetry/SKILL.md")
  write(join(root, ".agents", "skills", "studio-telemetry", "SKILL.md"), skillMd("studio-telemetry", STUDIO))
  expect(hook.likelySkills(root, cfg, "studio alert: chat turns failed, provider errors", null)).toEqual([])
})

test("a suggestion points at the standing worktree, never another branch's worktree", async () => {
  const cfg = new Ops(root)
  await si.refresh(root, cfg, { fetch: true })
  const index = si.load(root)
  const skill = si.allSkills(index).find((s) => s.name === "grafana-alerts") as si.IndexedSkill
  write(join(root, "wt", "obs", "feature-x", ".agents", "skills", "grafana-alerts", "SKILL.md"), "old copy\n")
  expect(si.whereToRead(root, cfg, skill, index)).toBe(
    "wh repos show obs .agents/skills/grafana-alerts/SKILL.md",
  )
  write(
    join(root, "wt", "obs", "main", ".agents", "skills", "grafana-alerts", "SKILL.md"),
    skillMd("grafana-alerts", ALERTS),
  )
  expect(si.whereToRead(root, cfg, skill, index)).toBe("wt/obs/main/.agents/skills/grafana-alerts/SKILL.md")
})

test("freshness: a mirror that moved, an old path read; doctor says so and --fix refreshes", async () => {
  const cfg = new Ops(root)
  await si.refresh(root, cfg, { fetch: true })
  expect(await si.freshness(root, cfg)).toEqual({ missing: [], extra: [], behind: [], old: [], failed: [] })
  // the mirror moves: a new commit upstream, fetched
  const src = join(tmp.dir, "obs-src")
  write(
    join(src, ".agents/skills/grafana-dashboards/SKILL.md"),
    skillMd("grafana-dashboards", "Build Grafana dashboards."),
  )
  await commitAll(src, "dashboards")
  await git.run(["push", "-q", remote, "main"], src)
  await wt.ensureMirror(cfg.repos.find((r) => r.name === "obs") as never)
  const later = Date.now() + si.PATH_STALE_MS + 60_000
  const f = await si.freshness(root, cfg, later)
  expect(f.behind).toEqual(["obs"])
  expect(f.old).toEqual(["app"])
  const before = await doctor.run(root)
  expect(before.checks.find((c) => c.id === "index-fresh")?.message).toContain("obs")
  const fixed = await doctor.run(root, { fix: true })
  expect(fixed.fixed.join(" ")).toContain("refreshed the skill index")
  expect(si.allSkills(si.load(root)).map((s) => s.name)).toContain("grafana-dashboards")
  expect((await si.freshness(root, cfg)).behind).toEqual([])
})
