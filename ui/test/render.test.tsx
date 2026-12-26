import { afterEach, expect, test } from "bun:test"
import type { TestRendererSetup } from "@opentui/core/testing"
import { testRender } from "@opentui/solid"
import type { Context } from "../src/actions.ts"
import { App } from "../src/app.tsx"
import type { Runner } from "../src/app.tsx"
import type { Loader, TidyRow } from "../src/data.ts"
import type { Dashboard } from "../src/types.ts"
import { footerLine, helpLines, helpWidth } from "../src/screen.ts"
import { co, fixture } from "./fixture.ts"
import { wrap } from "../src/text.ts"
import { safeLines } from "../src/view.tsx"

let setup: TestRendererSetup | undefined

afterEach(() => {
  setup?.renderer.destroy()
  setup = undefined
})

const ctx = (over: Partial<Context> = {}): Context => ({
  platform: "linux",
  env: { SHELL: "/bin/bash" },
  has: (bin) => bin === "lazygit",
  root: "/ops",
  pick: false,
  ...over,
})

function harness(
  load: () => Promise<Dashboard> = () => Promise.resolve(fixture()),
  tidy?: () => Promise<TidyRow[]>,
) {
  const calls: { kind: string; args: unknown[] }[] = []
  const loader: Loader = {
    dashboard: load,
    doctor: () => {
      calls.push({ kind: "doctor", args: [] })
      return Promise.resolve()
    },
    ...(tidy ? { tidy } : {}),
  }
  const runner: Runner = {
    interactive: (cmd, cwd) => {
      calls.push({ kind: "interactive", args: [cmd, cwd] })
      return Promise.resolve(null)
    },
    detached: (cmd, cwd) => {
      calls.push({ kind: "detached", args: [cmd, cwd] })
      return null
    },
    copy: (cmd, text) => {
      calls.push({ kind: "copy", args: [cmd, text] })
      return null
    },
    pick: (path) => calls.push({ kind: "pick", args: [path] }),
    quit: (code) => calls.push({ kind: "quit", args: [code] }),
  }
  return { calls, loader, runner }
}

async function mount(h: ReturnType<typeof harness>, context: Context, width = 100, height = 30) {
  setup = await testRender(
    () => <App loader={h.loader} runner={h.runner} ctx={context} refreshSeconds={3600} />,
    { width, height },
  )
  return setup
}

test("shows the tab bar and the home pane", async () => {
  const h = harness()
  const s = await mount(h, ctx())
  const frame = await s.waitForFrame((f) => f.includes("updated"))
  expect(frame).toMatch(/◆ wheelhouse\s+my-ops\s+solo\s+kernel 0\.3\.0/)
  expect(frame).toContain("1 Home")
  expect(frame).toContain("6 Doctor ✗1 !1")
  expect(frame).toContain("╭─ In short")
  expect(frame).toContain("╭─ Needs attention")
  expect(frame).toContain("Runs the shop's repos.")
  expect(frame).toContain("◇ Why login is flaky")
  expect(frame).toContain("hooks are not installed")
  expect(frame).toContain("kernel 0.3.1 is out")
})

test("lists checkouts and moves the selection", async () => {
  const h = harness()
  const s = await mount(h, ctx())
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("2")
  let frame = await s.waitForFrame((f) => f.includes("CHECKOUT"))
  expect(frame).toContain("feature/login")
  expect(frame).toContain("↑2↓1")
  expect(frame).toContain("api ▸ hotfix")
  expect(frame).toContain("detached@9999999")
  expect(frame).toContain("╭─ Repos · 3")
  expect(frame).toContain("▌ ✓ my-ops")
  s.mockInput.pressKey("j")
  frame = await s.waitForFrame((f) => f.includes("▌ ● api"))
  expect(frame).toContain("╭─ api")
  expect(frame).toContain("the public API")
  expect(frame).toContain("2 of 3")
  s.mockInput.pressEnter()
  await s.waitFor(() => h.calls.some((c) => c.kind === "interactive"))
  expect(h.calls.find((c) => c.kind === "interactive")?.args).toEqual([["lazygit"], "/src/api"])
})

const userSkill = (dir: string) => ({
  name: "rex",
  scope: "user",
  source: "user" as const,
  dir,
  description: "Use the rex CLI",
  problems: [],
  provides: [],
  requires: [],
})

test("moving down passes a row whose id another row has too", async () => {
  // The same user skill in ~/.agents/skills and ~/.claude/skills: the selection used to jump back to the first.
  const d = fixture()
  d.skills = [userSkill("/home/me/.agents/skills/rex"), userSkill("/home/me/.claude/skills/rex")]
  d.registry = []
  const h = harness(() => Promise.resolve(d))
  const s = await mount(h, ctx(), 140, 30)
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("5")
  await s.waitForFrame((f) => f.includes("1 of 2"))
  s.mockInput.pressKey("j")
  const frame = await s.waitForFrame((f) => f.includes("2 of 2"))
  expect(frame).toContain(".claude/skills/rex")
  s.mockInput.pressKey("j")
  await s.renderOnce()
  expect(s.captureCharFrame()).toContain("2 of 2")
})

test("filters a list with / and clears it with esc", async () => {
  const h = harness()
  const s = await mount(h, ctx())
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("2")
  await s.waitForFrame((f) => f.includes("CHECKOUT"))
  s.mockInput.pressKey("/")
  await s.mockInput.typeText("hotfix")
  let frame = await s.waitForFrame((f) => f.includes("/hotfix"))
  expect(frame).not.toContain("feature/login")
  expect(frame).toContain("api ▸ hotfix")
  s.mockInput.pressEscape()
  // A lone escape is told apart from an escape sequence by a short timeout in the input parser.
  await Bun.sleep(100)
  frame = await s.waitForFrame((f) => f.includes("feature/login"))
  expect(h.calls.some((c) => c.kind === "quit")).toBe(false)
  s.mockInput.pressKey("q")
  await s.waitFor(() => h.calls.some((c) => c.kind === "quit"))
})

test("pick mode writes the record folder and quits", async () => {
  const h = harness()
  const s = await mount(h, ctx({ pick: true }))
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("3")
  const frame = await s.waitForFrame((f) => f.includes("Why login is flaky"))
  expect(frame).toContain("quiet 44d")
  s.mockInput.pressEnter()
  await s.waitFor(() => h.calls.some((c) => c.kind === "quit"))
  expect(h.calls.find((c) => c.kind === "pick")?.args).toEqual([
    "/ops/records/investigations/2026-11-14-flaky-login",
  ])
})

test("doctor hides ok checks until a, and r reruns doctor", async () => {
  const h = harness()
  const s = await mount(h, ctx())
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressTab({ shift: true })
  let frame = await s.waitForFrame((f) => f.includes("MESSAGE"))
  expect(frame).toContain("hooks are not installed")
  expect(frame).not.toContain("Bun 1.4.4")
  s.mockInput.pressKey("a")
  frame = await s.waitForFrame((f) => f.includes("Bun 1.4.4"))
  s.mockInput.pressKey("r")
  await s.waitFor(() => h.calls.some((c) => c.kind === "doctor"))
})

test("repos: a shows the repos not cloned here and hides them again; the records mount is never listed", async () => {
  const base = fixture()
  const h = harness(() =>
    Promise.resolve({
      ...base,
      checkouts: [
        ...base.checkouts,
        co({ id: "records", label: "records", repo: "ops", kind: "records", path: "/ops/records" }),
        co({
          id: "web",
          label: "web",
          path: "/ops/wt/web/(not mirrored yet)",
          exists: false,
          isGit: false,
          branch: null,
          notCloned: true,
        }),
      ],
    }),
  )
  const s = await mount(h, ctx(), 120, 30)
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("2")
  let frame = await s.waitForFrame((f) => f.includes("CHECKOUT"))
  expect(frame).toContain("╭─ Repos · 3 of 4")
  expect(frame).not.toContain("not cloned")
  expect(frame).not.toMatch(/✓ records/)
  expect(frame).toContain("a all repos")
  s.mockInput.pressKey("a")
  frame = await s.waitForFrame((f) => f.includes("not cloned"))
  expect(frame).toContain("╭─ Repos · 4 ")
  expect(frame).toMatch(/○ web\s+not cloned/)
  expect(frame).toContain("a only checkouts")
  s.mockInput.pressKey("G")
  s.mockInput.pressKey("e")
  frame = await s.waitForFrame((f) => /●\s+not cloned here: wh repos sync web/.test(f))
  expect(h.calls.some((c) => c.kind === "interactive" || c.kind === "detached")).toBe(false)
  s.mockInput.pressKey("a")
  frame = await s.waitForFrame((f) => !f.includes("○ web"))
  expect(frame).toContain("╭─ Repos · 3 of 4")
})

test("keeps the last data and shows the error when wh fails", async () => {
  let fail = false
  const h = harness(() =>
    fail ? Promise.reject(new Error("wh dashboard: boom")) : Promise.resolve(fixture()),
  )
  const s = await mount(h, ctx())
  await s.waitForFrame((f) => f.includes("updated"))
  fail = true
  s.mockInput.pressKey("r")
  const frame = await s.waitForFrame((f) => f.includes("wh dashboard: boom"))
  expect(frame).toContain("Runs the shop's repos.")
})

test("draws the last dashboard built while the first fresh one is still running", async () => {
  const fresh = Promise.withResolvers<Dashboard>()
  const release = fresh.resolve
  const h = harness(() => fresh.promise)
  h.loader.cached = () => Promise.resolve(fixture())
  const s = await mount(h, ctx())
  const kept = await s.waitForFrame((f) => f.includes("Runs the shop's repos.") && f.includes("updating"))
  expect(kept).toContain("1 Home")
  release(fixture())
  await s.waitForFrame((f) => f.includes("updated") && !f.includes("updating"))
})

test("waits for the fresh dashboard when none was kept", async () => {
  const h = harness()
  h.loader.cached = () => Promise.resolve(null)
  const s = await mount(h, ctx())
  expect(await s.waitForFrame((f) => f.includes("updated"))).toContain("Runs the shop's repos.")
})

test("fits a very narrow terminal and an empty dashboard", async () => {
  const h = harness(() =>
    Promise.resolve({
      ...fixture(),
      checkouts: [],
      records: [],
      signals: [],
      skills: [],
      registry: [],
      notes: [],
      doctor: null,
    }),
  )
  const s = await mount(h, ctx(), 24, 8)
  let frame = await s.waitForFrame((f) => f.includes("1H"))
  for (const line of frame.split("\n")) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(24)
  s.mockInput.pressKey("2")
  frame = await s.waitForFrame((f) => f.includes("no checkouts"))
  s.mockInput.pressKey("6")
  frame = await s.waitForFrame((f) => f.includes("no doctor"))
})

test("help opens as a modal and any key closes it; wide screens put details beside the list", async () => {
  const h = harness()
  const s = await mount(h, ctx(), 130, 34)
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("?")
  let frame = await s.waitForFrame((f) => f.includes("╭─ Keys"))
  expect(frame).toContain("Act on the selection")
  expect(frame).toContain("any key closes")
  s.mockInput.pressKey("x")
  frame = await s.waitForFrame((f) => !f.includes("╭─ Keys"))
  s.mockInput.pressKey("2")
  frame = await s.waitForFrame((f) => f.includes("CHECKOUT"))
  const row = frame.split("\n").find((l) => l.includes("╭─ Repos")) ?? ""
  expect(row).toContain("╭─ my-ops")
})

test("the help window is wide enough for every line on a wide terminal, and fits a narrow one", () => {
  const w = helpWidth(140)
  for (const line of helpLines(w - 6)) expect(line.some((seg) => seg.text.endsWith("…"))).toBe(false)
  expect(helpWidth(50)).toBe(46)
  expect(helpWidth(10)).toBe(20)
})

test("a short terminal drops the help's blank lines so the last keys still show", () => {
  const all = helpLines(60)
  const short = helpLines(60, all.length - 1)
  expect(short.length).toBeLessThan(all.length)
  expect(short.some((l) => l.length === 0)).toBe(false)
  expect(
    short
      .at(-1)
      ?.map((s) => s.text)
      .join(""),
  ).toContain("quit")
})

test("space marks rows, t preselects tidy suggestions, and the batch keys act on the marked", async () => {
  const h = harness(undefined, () =>
    Promise.resolve([
      {
        dir: "records/workstreams/2026-10-01-new-cache",
        status: "open",
        idle: 44,
        suggestion: "archive",
        why: "no session for 44 days",
      },
    ]),
  )
  const s = await mount(h, ctx({ platform: "darwin", has: () => true, wh: ["/bun", "/cli.ts"] }))
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("3")
  await s.waitForFrame((f) => f.includes("Why login is flaky"))
  s.mockInput.pressKey(" ")
  let frame = await s.waitForFrame((f) => f.includes("1 marked"))
  expect(frame).toContain("◆")
  s.mockInput.pressKey(" ")
  await s.waitForFrame((f) => f.includes("2 marked"))
  // Only marking the last row keeps the selection there, so a third space unmarks it again.
  s.mockInput.pressKey("j")
  s.mockInput.pressKey(" ")
  await s.waitForFrame((f) => f.includes("3 marked"))
  s.mockInput.pressKey(" ")
  frame = await s.waitForFrame((f) => f.includes("unmarked"))
  expect(frame).toContain("2 marked")
  s.mockInput.pressEscape()
  await Bun.sleep(100)
  frame = await s.waitForFrame((f) => f.includes("marks cleared"))
  expect(frame).not.toContain("marked")
  // t marks what tidy suggests, replacing the marks.
  s.mockInput.pressKey("t")
  frame = await s.waitForFrame((f) => f.includes("tidy:"))
  expect(frame).toContain("1 marked")
  expect(frame).toContain("1 archive")
  // y copies an agent prompt for the marked record; a archives it through the kernel CLI.
  s.mockInput.pressKey("y")
  await s.waitFor(() => h.calls.some((c) => c.kind === "copy"))
  const copied = h.calls.find((c) => c.kind === "copy")?.args[1]
  expect(String(copied)).toContain("new-cache")
  expect(String(copied)).not.toContain("flaky-login")
  s.mockInput.pressKey("a")
  await s.waitFor(() =>
    h.calls.some((c) => c.kind === "interactive" && (c.args[0] as string[]).includes("archived")),
  )
  expect(h.calls.find((c) => c.kind === "interactive")?.args).toEqual([
    ["/bun", "/cli.ts", "record", "status", "new-cache", "archived", "--note", "archived in wh ui"],
    "/ops",
  ])
})

test("a long status message is cut with … to the terminal width", () => {
  const line = footerLine(
    { status: "wh wt rm app/try: removed worktrees wait in the trash for 30 days (wh wt restore)" } as never,
    40,
    false,
  )
  const text = line.map((s) => s.text).join("")
  expect(text.length).toBeLessThanOrEqual(40)
  expect(text.endsWith("…")).toBe(true)
})

test("recipes: the row shows its schedule, E toggles it here, R runs it now", async () => {
  const h = harness()
  const s = await mount(h, ctx({ wh: ["bun", "src/cli.ts"] }))
  await s.waitForFrame((f) => f.includes("updated"))
  s.mockInput.pressKey("3")
  // filter down to the recipe so the selection is on it whatever else the fixture holds
  s.mockInput.pressKey("/")
  for (const ch of "house") s.mockInput.pressKey(ch)
  const frame = await s.waitForFrame((f) => f.includes("Housekeeping"))
  expect(frame).toContain("recipe")
  expect(frame).toContain("off here")
  // leave the filter so the keys act on the row instead of typing into it
  s.mockInput.pressEscape()
  await Bun.sleep(100)
  s.mockInput.pressKey("E")
  await s.waitFor(() =>
    h.calls.some((c) => c.kind === "interactive" && (c.args[0] as string[]).includes("enable")),
  )
  expect(h.calls.find((c) => (c.args[0] as string[]).includes("enable"))?.args).toEqual([
    ["bun", "src/cli.ts", "recipe", "enable", "housekeeping"],
    "/ops",
  ])
  s.mockInput.pressKey("R")
  await s.waitFor(() =>
    h.calls.some((c) => c.kind === "interactive" && (c.args[0] as string[]).includes("run")),
  )
  expect(h.calls.find((c) => (c.args[0] as string[]).includes("run"))?.args).toEqual([
    ["bun", "src/cli.ts", "recipe", "run", "housekeeping"],
    "/ops",
  ])
})

test("a panel that cannot be drawn says so instead of freezing the screen", () => {
  const lines = safeLines(() => {
    throw new Error("undefined is not an object")
  })
  expect(lines[0]?.[0]?.text).toContain("could not draw this")
  expect(wrap(undefined as unknown as string, 20)).toEqual(wrap("", 20))
})
