import { expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { Ops, parseMinutes } from "../src/lib/config.ts"
import * as doctor from "../src/lib/doctor.ts"
import * as hook from "../src/lib/hook.ts"
import * as shim from "../src/lib/shim.ts"
import { TEMPLATE, makeOps, useTmp, write } from "./helpers.ts"

setDefaultTimeout(60_000)

const tmp = useTmp()
const posix = process.platform !== "win32"

test("sync.every: minutes, or a duration with a unit; anything else is the default", () => {
  expect(parseMinutes(30)).toBe(30)
  expect(parseMinutes("45m")).toBe(45)
  expect(parseMinutes("1h")).toBe(60)
  expect(parseMinutes("1.5 hours")).toBe(90)
  expect(parseMinutes("1d")).toBe(1440)
  expect(parseMinutes("90")).toBe(90)
  for (const bad of ["soon", "", 0, -5, "0h", null, undefined]) expect(parseMinutes(bad)).toBeNull()
})

test("session start syncs when the last sync is older than sync.every (default an hour)", async () => {
  const root = await makeOps(tmp.dir)
  let cfg = new Ops(root)
  expect(cfg.minutes("sync.every", hook.SYNC_EVERY_MINUTES)).toBe(60)
  expect(hook.syncDue(root, cfg)).toBe(true)
  const f = doctor.syncFile(root)
  writeFileSync(f, JSON.stringify({ at: new Date().toISOString() }))
  const now = Date.now()
  expect(hook.syncDue(root, cfg, now + 59 * 60_000)).toBe(false)
  expect(hook.syncDue(root, cfg, now + 61 * 60_000)).toBe(true)
  write(join(root, "config.local.yaml"), "sync:\n  every: 6h\n")
  cfg = new Ops(root)
  expect(hook.syncDue(root, cfg, now + 61 * 60_000)).toBe(false)
  expect(hook.syncDue(root, cfg, now + 7 * 3_600_000)).toBe(true)
  // Unreadable config: the default.
  expect(hook.syncDue(root, null, now + 61 * 60_000)).toBe(true)
})

async function wh(args: string[], env: Record<string, string>) {
  const proc = Bun.spawn(["bun", join(TEMPLATE, "src", "cli.ts"), ...args], {
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  return { out, code }
}

test("wh sync asks other hosts at most once a day; in between it keeps what they said", async () => {
  const root = await makeOps(tmp.dir)
  const env = { WHEELHOUSE_ROOT: root }
  const f = doctor.syncFile(root)
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
  writeFileSync(
    f,
    JSON.stringify({ at: hourAgo, checked: hourAgo, template: { latest: "kept" }, skills: [] }),
  )
  expect((await wh(["sync"], env)).code).toBe(0)
  let state = JSON.parse(readFileSync(f, "utf-8")) as doctor.SyncState
  expect(state.checked).toBe(hourAgo)
  expect(state.template?.latest).toBe("kept")
  expect(state.at).not.toBe(hourAgo)
  // A day later (or --full), it asks again.
  const dayAgo = new Date(Date.now() - 25 * 3_600_000).toISOString()
  writeFileSync(f, JSON.stringify({ at: dayAgo, checked: dayAgo, template: { latest: "kept" } }))
  await wh(["sync"], env)
  state = JSON.parse(readFileSync(f, "utf-8")) as doctor.SyncState
  expect(state.checked).not.toBe(dayAgo)
  expect(state.template?.latest).not.toBe("kept")
  writeFileSync(f, JSON.stringify({ ...state, template: { latest: "kept" } }))
  await wh(["sync", "--full"], env)
  expect((JSON.parse(readFileSync(f, "utf-8")) as doctor.SyncState).template?.latest).not.toBe("kept")
})

/** A fake `bun` that prints the script it was asked to run. */
function fakeBun(): string {
  const bin = join(tmp.dir, "fakebin")
  write(join(bin, "bun"), '#!/bin/sh\necho "$1"\n')
  chmodSync(join(bin, "bun"), 0o755)
  return bin
}

async function runShim(file: string, cwd: string, bin: string): Promise<string> {
  // PWD as a harness leaves it: the folder the agent started in, not the one this call runs in.
  const proc = Bun.spawn(["sh", file, "version"], {
    cwd,
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, PWD: tmp.dir },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  return out.trim()
}

test("the wh shim runs the ops repo you are in, else the one it was installed from", async () => {
  if (!posix) return
  const bin = fakeBun()
  const home = join(tmp.dir, "home-ops")
  const other = join(tmp.dir, "other-ops")
  for (const d of [home, other]) {
    write(join(d, "ops.yaml"), "name: x\n")
    write(join(d, "src", "cli.ts"), "\n")
  }
  // A template checkout has src/cli.ts but no ops.yaml: not an ops repo.
  const template = join(other, "wt", "wheelhouse", "main")
  write(join(template, "src", "cli.ts"), "\n")
  mkdirSync(join(other, "wt", "app", "main", "deep"), { recursive: true })
  const plain = join(tmp.dir, "plain")
  mkdirSync(plain, { recursive: true })
  const file = join(tmp.dir, "wh")
  writeFileSync(file, shim.posix(join(home, "src", "cli.ts")))
  expect(await runShim(file, other, bin)).toBe(join(other, "src", "cli.ts"))
  expect(await runShim(file, join(other, "wt", "app", "main", "deep"), bin)).toBe(
    join(other, "src", "cli.ts"),
  )
  expect(await runShim(file, template, bin)).toBe(join(other, "src", "cli.ts"))
  expect(await runShim(file, plain, bin)).toBe(join(home, "src", "cli.ts"))
  expect(await runShim(file, "/", bin)).toBe(join(home, "src", "cli.ts"))
  expect(shim.cmd("C:\\ops\\src\\cli.ts")).toContain('bun "C:\\ops\\src\\cli.ts" %*')
})

test("doctor's wh-command: the shim, an older one, none, or another program", async () => {
  const root = await makeOps(tmp.dir)
  const bin = join(tmp.dir, "bin")
  mkdirSync(bin, { recursive: true })
  const saved = process.env.PATH
  const state = async () => (await doctor.run(root)).checks.find((c) => c.id === "wh-command")?.state
  try {
    process.env.PATH = [
      bin,
      ...(saved ?? "").split(delimiter).filter((d) => !Bun.which("wh", { PATH: d })),
    ].join(delimiter)
    expect(await state()).toBe("warn")
    if (!posix) return
    const file = join(bin, "wh")
    writeFileSync(file, shim.posix(join(root, "src", "cli.ts")), { mode: 0o755 })
    expect(await state()).toBe("ok")
    writeFileSync(file, `#!/bin/sh\nexec bun "${join(root, "src", "cli.ts")}" "$@"\n`, { mode: 0o755 })
    expect(await state()).toBe("info")
    writeFileSync(file, "#!/bin/sh\necho warehouse\n", { mode: 0o755 })
    expect(await state()).toBe("warn")
  } finally {
    process.env.PATH = saved
  }
})

const V1 = (cli: string) => shim.posix(cli).replace(`${shim.SHIM_MARK} v${shim.SHIM_VERSION}`, shim.SHIM_MARK)
const V0 = (cli: string) => `#!/bin/sh\nexec bun "${cli}" "$@"\n`

test("a shim's version and fallback are read back from its text", () => {
  expect(shim.versionOf(shim.posix("/a/src/cli.ts"))).toBe(shim.SHIM_VERSION)
  expect(shim.versionOf(shim.cmd("C:\\a\\src\\cli.ts"))).toBe(shim.SHIM_VERSION)
  expect(shim.versionOf(V1("/a/src/cli.ts"))).toBe(1)
  expect(shim.versionOf(V0("/a/src/cli.ts"))).toBe(0)
  expect(shim.versionOf("#!/bin/sh\necho warehouse\n")).toBeNull()
  expect(shim.fallbackOf(shim.posix("/it's here/src/cli.ts"))).toBe("/it's here/src/cli.ts")
  expect(shim.fallbackOf(V0("/old/src/cli.ts"))).toBe("/old/src/cli.ts")
  expect(shim.fallbackOf(shim.cmd("C:\\ops\\src\\cli.ts"))).toBe("C:\\ops\\src\\cli.ts")
  expect(shim.fallbackOf("#!/bin/sh\necho hi\n")).toBeNull()
})

/** Run `fn` with PATH set to `dirs` alone, and the shim refresh allowed (the helpers turn it off). */
async function withPath<T>(dirs: string[], fn: () => T | Promise<T>): Promise<T> {
  const saved = process.env.PATH
  process.env.PATH = dirs.join(delimiter)
  delete process.env.WHEELHOUSE_NO_SHIM
  try {
    return await fn()
  } finally {
    process.env.PATH = saved
    process.env.WHEELHOUSE_NO_SHIM = "1"
  }
}

test("refresh rewrites an older shim in place, keeping its fallback, and leaves others alone", async () => {
  if (!posix) return
  const root = await makeOps(tmp.dir)
  const bin = join(tmp.dir, "bin-refresh")
  mkdirSync(bin, { recursive: true })
  const file = join(bin, "wh")
  const elsewhere = join(tmp.dir, "elsewhere-ops")
  write(join(elsewhere, "src", "cli.ts"), "\n")
  const fallback = join(elsewhere, "src", "cli.ts")
  await withPath([bin], () => {
    // The two-line launcher (0.7.5 and before) and the unversioned 0.7.6 shim are both rewritten.
    for (const old of [V0(fallback), V1(fallback)]) {
      writeFileSync(file, old, { mode: 0o755 })
      const r = shim.refresh(root)
      expect(r.action).toBe("updated")
      expect(readFileSync(file, "utf-8")).toBe(shim.posix(fallback))
      expect(Bun.which("wh", { PATH: bin })).toBe(file)
    }
    expect(shim.refresh(root).action).toBe("current")
    // A fallback that no longer exists becomes this ops repo's kernel.
    writeFileSync(file, V0(join(tmp.dir, "gone", "src", "cli.ts")), { mode: 0o755 })
    expect(shim.refresh(root).action).toBe("updated")
    expect(shim.fallbackOf(readFileSync(file, "utf-8"))).toBe(join(root, "src", "cli.ts"))
    // Another program called wh is never touched.
    writeFileSync(file, "#!/bin/sh\necho warehouse\n", { mode: 0o755 })
    expect(shim.refresh(root, { install: true }).action).toBe("skipped")
    expect(readFileSync(file, "utf-8")).toBe("#!/bin/sh\necho warehouse\n")
  })
})

test("refresh installs a missing wh only into a folder on PATH", async () => {
  if (!posix) return
  const root = await makeOps(tmp.dir)
  const onPathDir = join(tmp.dir, "bin-install")
  const offPathDir = join(tmp.dir, "bin-off")
  mkdirSync(onPathDir, { recursive: true })
  await withPath([onPathDir], () => {
    // Without install, a missing wh stays missing.
    expect(shim.refresh(root).action).toBe("skipped")
    const off = shim.refresh(root, { install: true, dir: offPathDir })
    expect(off.action).toBe("skipped")
    expect(existsSync(join(offPathDir, "wh"))).toBe(false)
    const on = shim.refresh(root, { install: true, dir: onPathDir })
    expect(on.action).toBe("installed")
    expect(readFileSync(join(onPathDir, "wh"), "utf-8")).toBe(shim.posix(join(root, "src", "cli.ts")))
    expect(shim.onPath().kind).toBe("shim")
  })
})

test("session start keeps the wh command current unless shim.auto is off", async () => {
  if (!posix) return
  const root = await makeOps(tmp.dir)
  const bin = join(tmp.dir, "bin-session")
  mkdirSync(bin, { recursive: true })
  const file = join(bin, "wh")
  const cli = join(root, "src", "cli.ts")
  writeFileSync(file, V0(cli), { mode: 0o755 })
  // WHEELHOUSE_NO_SHIM=1 (the helpers): nothing happens.
  hook.keepShim(root, new Ops(root))
  expect(readFileSync(file, "utf-8")).toBe(V0(cli))
  await withPath([bin], () => {
    write(join(root, "config.local.yaml"), "shim:\n  auto: false\n")
    hook.keepShim(root, new Ops(root))
    expect(readFileSync(file, "utf-8")).toBe(V0(cli))
    write(join(root, "config.local.yaml"), "")
    hook.keepShim(root, new Ops(root))
    expect(readFileSync(file, "utf-8")).toBe(shim.posix(cli))
    expect(readFileSync(join(root, ".cache", "notes.json"), "utf-8")).toContain("Updated your `wh` command")
  })
})

test("doctor --fix rewrites an older shim", async () => {
  if (!posix) return
  const root = await makeOps(tmp.dir)
  const bin = join(tmp.dir, "bin-doctor-fix")
  mkdirSync(bin, { recursive: true })
  const file = join(bin, "wh")
  writeFileSync(file, V0(join(root, "src", "cli.ts")), { mode: 0o755 })
  await withPath(
    [bin, ...(process.env.PATH ?? "").split(delimiter).filter((d) => !Bun.which("wh", { PATH: d }))],
    async () => {
      const before = (await doctor.run(root)).checks.find((c) => c.id === "wh-command")
      expect(before?.state).toBe("info")
      expect(before?.auto).toBeTruthy()
      const after = await doctor.run(root, { fix: true })
      expect(after.checks.find((c) => c.id === "wh-command")?.state).toBe("ok")
      expect(after.fixed.some((f) => f.includes("wh command"))).toBe(true)
    },
  )
})
