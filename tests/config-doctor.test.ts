import { beforeEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as doctor from "../src/lib/doctor.ts"
import * as hook from "../src/lib/hook.ts"
import * as manual from "../src/lib/manual.ts"
import * as git from "../src/lib/git.ts"
import { commitAll, makeOps, makeRepo, useTmp, write } from "./helpers.ts"

const tmp = useTmp()
let root = ""
beforeEach(async () => {
  root = await makeOps(tmp.dir)
})

test("serviceMap: the manual maps services to repos, examples skipped", () => {
  // The seed already ships the section with an example row; make the example real.
  const text = readFileSync(join(root, "MANUAL.md"), "utf-8")
  write(join(root, "MANUAL.md"), text.replace("(example) dns", "dns"))
  expect(manual.serviceMap(root)).toEqual([
    { name: "dns", about: "the resolver every machine uses", repo: "homeserver" },
  ])
})

test("a prompt naming a service finds the repo that answers for it", async () => {
  const home = await makeRepo(tmp.dir, "homeserver")
  root = await makeOps(tmp.dir, {
    name: "ops-routed",
    repos: `repos:\n  homeserver:\n    path: ${home}\n    about: Docker compose stacks.\n`,
  })
  const text = readFileSync(join(root, "MANUAL.md"), "utf-8")
  write(
    join(root, "MANUAL.md"),
    text.replace(
      "| (example) dns | the resolver every machine uses | homeserver |",
      "| unbound | the DNS resolver | homeserver |",
    ),
  )
  const cfg = new (await import("../src/lib/config.ts")).Ops(root)
  const services = manual.serviceMap(root)
  expect(hook.likelyRepo(cfg, "why is unbound resolving slowly", services)).toBe("homeserver")
  expect(hook.likelyRepo(cfg, "why is unbound resolving slowly")).toBeNull()
  // The prompt hook carries the map through.
  const r = await hook.handle(
    "prompt",
    { session_id: "s", cwd: root, prompt: "the unbound cache is full" },
    root,
  )
  expect(String(r.context)).toContain("Likely repo: homeserver")
})

test("doctor: online checks run only with --online; failures under the sandbox are inconclusive", async () => {
  const cfgYaml = readFileSync(join(root, "config.yaml"), "utf-8")
  write(
    join(root, "config.yaml"),
    `${cfgYaml.replace(/\nchecks: \[\]\n*$/, "\n")}checks:
  - id: offline-echo
    run: echo fine
    fix: x
  - id: online-echo
    run: echo net
    fix: x
    online: true
  - id: keychain-ish
    run: sh -c 'echo keychain EPERM >&2; exit 1'
    fix: x
`,
  )
  const offline = await doctor.run(root)
  const states = (r: doctor.Report) =>
    Object.fromEntries(r.checks.filter((c) => c.section === "local").map((c) => [c.id, c.state]))
  expect(states(offline)).toEqual({ "offline-echo": "ok", "keychain-ish": "warn", online: "info" })
  const online = await doctor.run(root, { online: true })
  expect(states(online)).toEqual({
    "offline-echo": "ok",
    "online-echo": "ok",
    "keychain-ish": "warn",
  })
  delete process.env.SANDBOX_RUNTIME
  const tmpdir = process.env.TMPDIR
  process.env.TMPDIR = "/var/folders/claude-sandbox/tmp"
  try {
    const sbx = await doctor.run(root)
    const flagged = sbx.checks.find((c) => c.id === "keychain-ish")
    expect(flagged?.state).toBe("info")
    expect(flagged?.message).toContain("inconclusive under the sandbox")
  } finally {
    if (tmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = tmpdir
  }
})

test("doctor --online: the ops repo behind its remote is a warning, up to date is ok", async () => {
  await commitAll(root, "init")
  const bare = join(tmp.dir, "ops-origin.git")
  await git.run(["init", "-q", "--bare", "-b", "main", bare], tmp.dir)
  await git.run(["remote", "add", "origin", bare], root)
  await git.run(["push", "-q", "-u", "origin", "main"], root)
  const up = await doctor.run(root, { online: true })
  expect(up.checks.find((c) => c.id === "fresh")?.state).toBe("ok")
  // A teammate merges something; this machine has not pulled.
  const other = join(tmp.dir, "teammate")
  await git.run(["clone", "-q", bare, other], tmp.dir)
  write(join(other, "skill.md"), "merged elsewhere\n")
  await commitAll(other, "teammate work")
  await git.run(["push", "-q", "origin", "main"], other)
  const behind = await doctor.run(root, { online: true })
  const fresh = behind.checks.find((c) => c.id === "fresh")
  expect(fresh?.state).toBe("warn")
  expect(fresh?.message).toContain("1 commit(s) behind")
  // Offline, the check does not run at all.
  const offline = await doctor.run(root)
  expect(offline.checks.some((c) => c.id === "fresh")).toBe(false)
}, 60_000)
