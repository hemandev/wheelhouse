import { expect, test } from "bun:test"
import { join } from "node:path"
import type { Context } from "../ui/src/actions.ts"
import {
  actionFor,
  batchFor,
  clipboardCommand,
  editorLaunch,
  fileManagerCommand,
  isGuiEditor,
  openerCommand,
  recordsPrompt,
  shellCommand,
  splitCommand,
} from "../ui/src/actions.ts"
import { skillCount } from "../ui/src/counts.ts"
import { FULL_MIN_MS, Serial, errorLine, fullEvery, parseDashboard } from "../ui/src/data.ts"
import {
  branchLabel,
  checkoutItem,
  columnWidths,
  COLUMNS,
  emptyText,
  filterItems,
  formatRow,
  homeCounts,
  items,
  recordItem,
  resolveIndex,
  windowStart,
} from "../ui/src/rows.ts"
import { glanceLine, panels, stack, tiles } from "../ui/src/home.ts"
import {
  detailLines,
  footerLine,
  geometry,
  headerLine,
  inner,
  listLines,
  panelFooter,
  panelTitle,
  tabLines,
} from "../ui/src/screen.ts"
import type { ViewState } from "../ui/src/screen.ts"
import type { Line } from "../ui/src/text.ts"
import { clipLine, clock, fit, lineWidth, padLine, truncate, width, wrap } from "../ui/src/text.ts"
import { co, demo, fixture } from "../ui/test/fixture.ts"
import type { Item } from "../ui/src/rows.ts"

const opts = { onlyChanges: false, allChecks: false, allRepos: false }

function ctx(over: Partial<Context> = {}): Context {
  return {
    platform: "linux",
    env: { SHELL: "/bin/zsh" },
    has: () => true,
    root: "/ops",
    pick: false,
    ...over,
  }
}

test("truncate and fit keep to the width, with an ellipsis when cut", () => {
  expect(truncate("hello world", 20)).toBe("hello world")
  expect(truncate("hello world", 6)).toBe("hello…")
  expect(truncate("hello", 0)).toBe("")
  expect(truncate("a\nb", 5)).toBe("a b")
  expect(fit("ab", 4)).toBe("ab  ")
  expect(fit("ab", 4, "right")).toBe("  ab")
  expect(width(truncate("日本語のテキスト", 7))).toBeLessThanOrEqual(7)
  expect(wrap("one two three four", 9)).toEqual(["one two", "three", "four"])
})

test("clipLine cuts coloured segments at the width", () => {
  const line = [{ text: "abc", tone: "dim" as const }, { text: "defgh" }]
  expect(clipLine(line, 20)).toEqual(line)
  const cut = clipLine(line, 5)
  expect(cut.map((s) => s.text).join("")).toBe("abcd…")
  expect(cut[0]?.tone).toBe("dim")
  expect(clipLine(line, 0)).toEqual([])
})

test("checkout rows show changes, ahead/behind, branch or detached sha, and state", () => {
  const d = fixture()
  const [ops, api, hotfix] = d.checkouts.map((c) => checkoutItem(c))
  expect(ops?.cells).toEqual(["my-ops", "main", "", "", "", "2h"])
  expect(ops?.icon).toBe("✓")
  expect(api?.cells).toEqual(["api", "feature/login", "↑2↓1", "3", "", "5m"])
  expect(api?.tone).toBe("accent")
  expect(api?.icon).toBe("●")
  expect(hotfix?.cells.slice(0, 5)).toEqual(["api ▸ hotfix", "detached@9999999", "", "", "rebase"])
  expect(hotfix?.tone).toBe("warn")
  expect(hotfix?.icon).toBe("!")
  expect(api?.preview).toContainEqual(["protect", "migrations/"])
  const gone = { ...(fixture().checkouts[1] as (typeof d.checkouts)[number]), exists: false }
  expect(branchLabel(gone)).toBe("missing")
  expect(checkoutItem(gone).tone).toBe("fail")
})

test("record rows mark quiet records and point at the main file", () => {
  const [open, quiet] = fixture().records.map(recordItem)
  expect(open?.cells).toEqual(["Why login is flaky", "investigation", "open", "2026-11-14"])
  expect(open?.file).toEndWith("investigation.md")
  expect(open?.slug).toBe("flaky-login")
  expect(quiet?.cells[1]).toBe("workstream")
  expect(quiet?.cells[2]).toBe("quiet 44d")
  expect(quiet?.icon).toBe("◌")
  expect(quiet?.preview).toContainEqual(["next", "-"])
})

test("items: repos only with changes, doctor hides ok checks, skills include registry problems", () => {
  const d = fixture()
  expect(items("repos", d, opts).map((i) => i.id)).toEqual(["ops", "api", "api/hotfix"])
  expect(items("repos", d, { ...opts, onlyChanges: true }).map((i) => i.id)).toEqual(["api"])
  expect(items("doctor", d, opts).map((i) => i.id)).toEqual(["ops/manual", "ops/hooks"])
  expect(items("doctor", d, { ...opts, allChecks: true })).toHaveLength(3)
  expect(items("skills", d, opts).map((i) => i.id)).toEqual(["ops:investigate", "registry:browse"])
  expect(items("signals", d, opts)[0]?.cells).toEqual([
    "ready",
    "skill:investigate",
    "the skill never says where evidence goes",
    "3",
    "2.25",
    "ops",
  ])
  expect(items("records", null, opts)).toEqual([])
  expect(items("doctor", { ...d, doctor: null }, opts)).toEqual([])
})

/** A team ops repo: the records mount, repos never cloned, one with only a pinned worktree, one whose folder went. */
function team(): ReturnType<typeof fixture> {
  const d = fixture()
  const placeholder = (id: string) =>
    co({
      id,
      label: id,
      path: `/ops/wt/${id}/(not mirrored yet)`,
      exists: false,
      isGit: false,
      branch: null,
      notCloned: true,
    })
  return {
    ...d,
    checkouts: [
      ...d.checkouts.slice(0, 1),
      co({ id: "records", label: "records", repo: "ops", kind: "records", path: "/ops/records", changes: 2 }),
      ...d.checkouts.slice(1),
      placeholder("web"),
      placeholder("kernel"),
      co({
        id: "kernel/ui",
        label: "kernel ▸ ui",
        repo: "kernel",
        kind: "worktree",
        path: "/ops/wt/kernel/ui",
      }),
      co({
        id: "api/gone",
        label: "api ▸ gone",
        repo: "api",
        kind: "worktree",
        path: "/ops/wt/api/gone",
        exists: false,
      }),
    ],
  }
}

test("repos: only checkouts on disk by default; a shows the repos not cloned, dim; never the records mount", () => {
  const d = team()
  const shown = items("repos", d, opts)
  expect(shown.map((i) => i.id)).toEqual(["ops", "api", "api/hotfix", "kernel/ui", "api/gone"])
  // A checkout that should be there and is not stays red.
  const gone = shown.find((i) => i.id === "api/gone")
  expect(gone?.cells[1]).toBe("missing")
  expect(gone?.icon).toBe("✗")
  const all = items("repos", d, { ...opts, allRepos: true })
  expect(all.map((i) => i.id)).toEqual(["ops", "api", "api/hotfix", "web", "kernel", "kernel/ui", "api/gone"])
  const web = all.find((i) => i.id === "web")
  expect(web?.cells.slice(0, 2)).toEqual(["web", "not cloned"])
  expect(web?.icon).toBe("○")
  expect(web?.iconTone).toBe("faint")
  expect(web?.tone).toBe("dim")
  expect(web?.cellTones?.[0]).toBe("dim")
  expect(web?.dir).toBeUndefined()
  expect(web?.pick).toBeUndefined()
  // A repo with only pinned worktrees heads them, without a ✗.
  const kernel = all.find((i) => i.id === "kernel")
  expect(kernel?.cells[1]).toBe("worktrees only")
  expect(kernel?.icon).toBe("○")
  expect(kernel?.preview.map(([l]) => l)).toContain("standing")
  // d (only changes) still applies on top.
  expect(items("repos", d, { ...opts, allRepos: true, onlyChanges: true }).map((i) => i.id)).toEqual(["api"])
  expect(homeCounts(d).dirty).toBe(1)
})

test("repos: the title counts what is shown of everything; keys and hints follow the a toggle", () => {
  const d = team()
  const view = (allRepos: boolean): ViewState => ({
    ...base,
    data: d,
    opts: { ...opts, allRepos },
    items: items("repos", d, { ...opts, allRepos }),
  })
  // The git state's time is local, so compute it the same way.
  const git = clock(new Date(d.checkoutsAt))
  expect(panelTitle("repos", view(false))).toBe(` Repos · 5 of 7 · git ${git} `)
  expect(panelTitle("repos", view(true))).toBe(` Repos · 7 · git ${git} `)
  expect(panelTitle("repos", { ...view(true), data: { ...d, checkoutsAt: "" } })).toBe(" Repos · 7 ")
  expect(panelTitle("records", { ...base, items: items("records", d, opts) })).toBe(" Records · 3 ")
  expect(text([footerLine(view(false), 200, true)])).toContain("a all repos")
  expect(text([footerLine(view(true), 200, true)])).toContain("a only checkouts")
  const web = view(true).items.find((i) => i.id === "web")
  const detail = text(detailLines(web, "repos", { w: 60, h: 12 }, { ...opts, allRepos: true }))
  expect(detail).toContain("wh repos sync web")
  expect(detail).toContain("a only checkouts")
  expect(detail).not.toContain("lazygit")
  for (const key of ["enter", "e", "g", "s", "o"] as const)
    expect(actionFor("repos", key, web, ctx())).toEqual({
      type: "message",
      text: "not cloned here: wh repos sync web",
    })
  expect(batchFor("repos", "y", web ? [web] : [], ctx({ has: () => true }))).toEqual({
    type: "message",
    text: "nothing selected",
  })
  expect(emptyText("repos", { ...d, checkouts: d.checkouts.filter((c) => c.notCloned) }, opts, "")).toBe(
    "no repo is cloned here (a shows all repos)",
  )
})

test("the demo dashboard (shots) hides its records mount and repos not cloned", () => {
  const ids = items("repos", demo(), opts).map((i) => i.id)
  expect(ids).not.toContain("records")
  expect(ids).not.toContain("web")
  expect(ids).toContain("wheelhouse/ui-repos")
})

test("filter matches every word, case-insensitively", () => {
  const list = items("repos", fixture(), opts)
  expect(filterItems(list, "").length).toBe(3)
  expect(filterItems(list, "API").map((i) => i.id)).toEqual(["api", "api/hotfix"])
  expect(filterItems(list, "api rebase").map((i) => i.id)).toEqual(["api/hotfix"])
  expect(filterItems(list, "public").map((i) => i.id)).toEqual(["api"])
  expect(filterItems(list, "nothing-like-this")).toEqual([])
})

test("column widths fit the content; the flexible column shrinks, or grows into spare room", () => {
  const rows = items("repos", fixture(), opts).map((i) => i.cells)
  const natural = [12, 16, 4, 7, 6, 3]
  const used = natural.reduce((a, b) => a + b, 0) + 5
  expect(columnWidths(COLUMNS.repos, rows, used)).toEqual(natural)
  expect(columnWidths(COLUMNS.repos, rows, used + 10)[0]).toBe(22)
  expect(columnWidths(COLUMNS.repos, rows, 200)[0]).toBe(40)
  const narrow = columnWidths(COLUMNS.repos, rows, 45)
  expect(narrow[0]).toBe(12 - (used - 45))
  const line = formatRow(rows[1] ?? [], COLUMNS.repos, narrow)
  expect(width(line)).toBe(45)
})

test("selection follows the item id, then the nearest position", () => {
  const list = items("repos", fixture(), opts)
  expect(resolveIndex(list, "api/hotfix", 0)).toBe(2)
  expect(resolveIndex(list, "gone", 1)).toBe(1)
  expect(resolveIndex(list, "gone", 9)).toBe(2)
  expect(resolveIndex([], "api", 0)).toBe(-1)
  expect(windowStart(0, 100, 10)).toBe(0)
  expect(windowStart(50, 100, 10)).toBe(45)
  expect(windowStart(99, 100, 10)).toBe(90)
  expect(windowStart(3, 5, 10)).toBe(0)
})

const text = (lines: Line[]) => lines.map((l) => l.map((x) => x.text).join("")).join("\n")

test("home: counts, tiles, panels, and stacking them in the height there is", () => {
  const d = fixture()
  expect(homeCounts(d)).toEqual({ dirty: 1, open: 2, quiet: 1, ready: 1, warn: 1, fail: 1 })
  expect(tiles(d).map((t) => t.value)).toEqual(["1", "2", "1", "1", "✗ 1  ! 1"])
  expect(tiles({ ...d, doctor: null }).at(-1)?.label).toBe("no doctor report")
  expect(lineWidth(glanceLine(d, 60))).toBeLessThanOrEqual(60)

  const p = panels(d, 60)
  expect(text(p.short.lines)).toContain("Runs the shop's repos.")
  const attention = text(p.attention.lines)
  expect(attention).toContain("✗ hooks are not installed")
  expect(attention.indexOf("hooks are not installed")).toBeLessThan(attention.indexOf("MANUAL.md is thin"))
  expect(p.attention.tone).toBe("fail")
  expect(text(p.work.lines)).toContain("Why login is flaky")
  expect(text(p.work.lines)).toContain("↳ Check the session cookie.")
  const placeholder = panels({ ...d, manual: { ...d.manual, inShort: "(to fill in)" }, doctor: null }, 60)
  expect(text(placeholder.short.lines)).toContain("still to fill in")
  expect(text(placeholder.attention.lines)).toContain("No doctor report yet")

  const list = [p.short, p.attention, p.work, p.notes]
  const roomy = stack(list, 40)
  expect(roomy.map((x) => x.lines.length)).toEqual(list.map((x) => x.lines.length))
  const tight = stack(list, 8)
  expect(tight).toHaveLength(2)
  expect(tight.reduce((n, x) => n + x.lines.length + 2, 0)).toBe(8)
  expect(text(tight[1]?.lines ?? [])).toContain("… more")
})

const base: ViewState = {
  pane: "repos",
  data: fixture(),
  updated: new Date(2026, 10, 14, 9, 5, 7),
  error: null,
  status: "",
  busy: "",
  filter: "",
  filtering: false,
  help: false,
  pick: false,
  opts,
  items: items("repos", fixture(), opts),
  selected: 1,
  marks: [],
}

test("geometry: details beside the list when wide, below when narrower, none when compact", () => {
  const wide = geometry(140, 40)
  expect(wide.detail?.side).toBe(true)
  expect(wide.list.w + 1 + (wide.detail?.w ?? 0)).toBe(wide.body.w)
  const mid = geometry(100, 30)
  expect(mid.detail?.side).toBe(false)
  expect(mid.list.h + (mid.detail?.h ?? 0)).toBe(mid.body.h)
  const tiny = geometry(40, 10)
  expect(tiny.compact).toBe(true)
  expect(tiny.detail).toBeNull()
  for (const [c, r] of [
    [10, 3],
    [80, 24],
    [200, 60],
  ] as const) {
    const g = geometry(c, r)
    expect(1 + g.tabRows + g.body.h + 1).toBe(r)
  }
})

test("chrome lines keep to the width: header, tabs with badges, footer", () => {
  for (const cols of [20, 60, 100, 160]) {
    expect(lineWidth(headerLine(base, cols))).toBeLessThanOrEqual(cols)
    for (const l of tabLines("repos", base.data, cols, false)) expect(lineWidth(l)).toBeLessThanOrEqual(cols)
    expect(lineWidth(footerLine(base, cols, true))).toBeLessThanOrEqual(cols)
  }
  const header = text([headerLine(base, 100)])
  expect(header).toContain("my-ops")
  expect(header).toContain("kernel 0.3.0")
  expect(header).toContain("updated 09:05:07")
  const tabs = text(tabLines("repos", base.data, 100, false))
  expect(tabs).toContain("Repos ●1")
  expect(tabs).toContain("Doctor ✗1 !1")
  expect(tabs).toContain("━")
  expect(text([footerLine({ ...base, error: "wh dashboard: boom" }, 80, true)])).toContain(
    "wh dashboard: boom",
  )
  expect(text([footerLine({ ...base, filtering: true, filter: "api" }, 80, true)])).toContain("api▏")
})

test("list and detail lines: a header, the selection marked and padded, the item's keys", () => {
  const size = inner(geometry(100, 30).list)
  const lines = listLines(base, "repos", size)
  expect(lines.length).toBeLessThanOrEqual(size.h)
  for (const l of lines) expect(lineWidth(l)).toBe(size.w)
  const shown = text(lines).split("\n")
  expect(shown[0]).toContain("CHECKOUT")
  expect((lines[2] ?? []).every((x) => x.selected)).toBe(true)
  expect(shown[2]).toMatch(/^▌ ● api/)
  expect(text(listLines({ ...base, items: [], selected: -1, marks: [] }, "repos", size))).toContain(
    "no checkouts",
  )
  const marked = text(listLines({ ...base, marks: [base.items[1]?.id ?? ""] }, "repos", size)).split("\n")
  expect(marked[2]).toMatch(/^▌◆/)
  expect(marked[1]).toMatch(/^ {2}✓/)
  expect(panelFooter({ ...base, marks: ["api"] })).toContain("1 marked")
  const detail = text(detailLines(base.items[1], "repos", { w: 60, h: 10 }))
  expect(detail).toContain("the public API")
  expect(detail).toContain("lazygit")
  expect(detailLines(undefined, "repos", { w: 60, h: 10 })).toHaveLength(1)
  expect(lineWidth(padLine([{ text: "ab" }], 5))).toBe(5)
})

test("editor: ui.editor, then $VISUAL, then $EDITOR; else the OS opener in the background", () => {
  expect(editorLaunch("/f.md", { platform: "linux", env: { VISUAL: "nvim", EDITOR: "vi" } }, "/")).toEqual({
    type: "interactive",
    cmd: ["nvim", "/f.md"],
    cwd: "/",
  })
  expect(editorLaunch("/f.md", { platform: "linux", env: { EDITOR: "vi" } }, "/")).toMatchObject({
    type: "interactive",
    cmd: ["vi", "/f.md"],
  })
  // A GUI editor starts detached in auto mode, so the dashboard stays.
  expect(editorLaunch("/f.md", { platform: "linux", env: { EDITOR: "code --wait" } }, "/")).toEqual({
    type: "detached",
    cmd: ["code", "--wait", "/f.md"],
    cwd: "/",
  })
  expect(editorLaunch("/f.md", { platform: "darwin", env: {} }, "/")).toEqual({
    type: "detached",
    cmd: ["open", "/f.md"],
    cwd: "/",
  })
  expect(editorLaunch("/f.md", { platform: "linux", env: { EDITOR: " " } }, "/")).toMatchObject({
    type: "detached",
    cmd: ["xdg-open", "/f.md"],
  })
  const env = { VISUAL: "nvim", EDITOR: "vi" }
  expect(editorLaunch("/f.md", { platform: "linux", env, editor: "zed" }, "/")).toEqual({
    type: "detached",
    cmd: ["zed", "/f.md"],
    cwd: "/",
  })
  expect(editorLaunch("/f.md", { platform: "linux", env, editor: "hx" }, "/")).toMatchObject({
    type: "interactive",
    cmd: ["hx", "/f.md"],
  })
  expect(
    editorLaunch("/f.md", { platform: "darwin", env, editor: `"/Applications/My Editor" -w` }, "/"),
  ).toEqual({
    type: "interactive",
    cmd: ["/Applications/My Editor", "-w", "/f.md"],
    cwd: "/",
  })
  // editor_mode overrides the guess either way; an unknown mode is auto.
  expect(
    editorLaunch(
      "/f.md",
      { platform: "darwin", env, editor: `"/Applications/My Editor" -w`, editorMode: "gui" },
      "/",
    ),
  ).toMatchObject({ type: "detached" })
  expect(
    editorLaunch("/f.md", { platform: "linux", env, editor: "zed --wait", editorMode: "terminal" }, "/"),
  ).toEqual({
    type: "interactive",
    cmd: ["zed", "--wait", "/f.md"],
    cwd: "/",
  })
  expect(editorLaunch("/f.md", { platform: "linux", env, editorMode: "gui" }, "/")).toMatchObject({
    type: "detached",
    cmd: ["nvim", "/f.md"],
  })
  expect(
    editorLaunch("/f.md", { platform: "linux", env, editor: "zed", editorMode: "sideways" }, "/"),
  ).toMatchObject({ type: "detached" })
  expect(
    editorLaunch("/f.md", { platform: "linux", env: {}, editor: " ", editorMode: "terminal" }, "/"),
  ).toMatchObject({
    type: "detached",
    cmd: ["xdg-open", "/f.md"],
  })
  for (const gui of [
    "zed",
    "zeditor",
    "code -n",
    "cursor",
    "/usr/local/bin/subl",
    "C:\\Tools\\Code.exe",
    "open -a Zed",
    "idea",
  ])
    expect(isGuiEditor(splitCommand(gui))).toBe(true)
  for (const tui of ["nvim", "vim", "vi", "nano", "hx", "emacs -nw", "micro", "kak"])
    expect(isGuiEditor(splitCommand(tui))).toBe(false)
  // The key passes ui.editor through: e on a repo opens the folder in it.
  const [, api] = items("repos", fixture(), opts)
  expect(actionFor("repos", "e", api, ctx({ editor: "zed", env }))).toEqual({
    type: "detached",
    cmd: ["zed", "/src/api"],
    cwd: "/src/api",
  })
  expect(openerCommand("C:\\f.md", "win32")).toEqual(["cmd", "/c", "start", "", "C:\\f.md"])
  expect(splitCommand(`"/Applications/My Editor" -w 'a b'`)).toEqual(["/Applications/My Editor", "-w", "a b"])
})

test("shell and file manager per platform", () => {
  expect(shellCommand("linux", { SHELL: "/bin/fish" })).toEqual(["/bin/fish"])
  expect(shellCommand("darwin", {})).toEqual(["/bin/sh"])
  expect(shellCommand("win32", { COMSPEC: "C:\\Windows\\system32\\cmd.exe" })).toEqual([
    "C:\\Windows\\system32\\cmd.exe",
  ])
  expect(shellCommand("win32", {})).toEqual(["cmd.exe"])
  expect(fileManagerCommand("/d", "darwin")).toEqual(["open", "/d"])
  expect(fileManagerCommand("/d", "linux")).toEqual(["xdg-open", "/d"])
  expect(fileManagerCommand("C:\\d", "win32")).toEqual(["explorer", "C:\\d"])
})

test("keys pick the action for the selected item", () => {
  const d = fixture()
  const [, api] = items("repos", d, opts)
  const [record] = items("records", d, opts)
  const [skill, registry] = items("skills", d, opts)
  expect(actionFor("repos", "enter", api, ctx())).toEqual({
    type: "interactive",
    cmd: ["lazygit"],
    cwd: "/src/api",
  })
  expect(actionFor("repos", "enter", api, ctx({ has: () => false }))).toMatchObject({
    type: "interactive",
    cmd: ["/bin/zsh"],
    cwd: "/src/api",
    note: "lazygit is not on PATH: opened a shell instead",
  })
  expect(actionFor("repos", "e", api, ctx({ env: { EDITOR: "vim" } }))).toMatchObject({
    cmd: ["vim", "/src/api"],
  })
  expect(actionFor("repos", "s", api, ctx())).toMatchObject({ cmd: ["/bin/zsh"], cwd: "/src/api" })
  expect(actionFor("repos", "o", api, ctx({ platform: "darwin" }))).toMatchObject({
    type: "detached",
    cmd: ["open", "/src/api"],
  })
  expect(actionFor("records", "enter", record, ctx({ env: { EDITOR: "vim" } }))).toMatchObject({
    cmd: ["vim", record?.file],
  })
  expect(actionFor("records", "g", record, ctx())).toMatchObject({ cmd: ["lazygit"], cwd: "/ops" })
  expect(actionFor("records", "c", record, ctx())).toEqual({
    type: "interactive",
    cmd: ["opencode", "--prompt", "continue flaky-login"],
    cwd: "/ops",
  })
  expect(actionFor("records", "c", record, ctx({ has: () => false }))).toMatchObject({ type: "message" })
  expect(actionFor("repos", "c", api, ctx())).toMatchObject({ type: "message" })
  expect(actionFor("skills", "enter", skill, ctx({ env: { VISUAL: "hx" } }))).toMatchObject({
    cmd: ["hx", join("/ops/.agents/skills/investigate", "SKILL.md")],
  })
  expect(actionFor("skills", "enter", registry, ctx())).toMatchObject({ type: "message" })
  expect(actionFor("doctor", "enter", items("doctor", d, opts)[0], ctx())).toEqual({ type: "none" })
  expect(actionFor("repos", "e", undefined, ctx())).toEqual({ type: "message", text: "nothing selected" })
  expect(
    actionFor("home", "e", undefined, ctx({ manual: "/ops/MANUAL.md", env: { EDITOR: "vi" } })),
  ).toMatchObject({
    cmd: ["vi", "/ops/MANUAL.md"],
  })
})

test("pick mode: enter on a checkout or record picks its folder", () => {
  const d = fixture()
  const [, api] = items("repos", d, opts)
  const [record] = items("records", d, opts)
  const [skill] = items("skills", d, opts)
  expect(actionFor("repos", "enter", api, ctx({ pick: true }))).toEqual({ type: "pick", path: "/src/api" })
  expect(actionFor("records", "enter", record, ctx({ pick: true }))).toEqual({
    type: "pick",
    path: "/ops/records/investigations/2026-11-14-flaky-login",
  })
  expect(actionFor("skills", "enter", skill, ctx({ pick: true, env: { EDITOR: "vi" } }))).toMatchObject({
    type: "interactive",
  })
  expect(actionFor("repos", "e", api, ctx({ pick: true, env: { EDITOR: "vi" } }))).toMatchObject({
    type: "interactive",
  })
})

test("clipboard: pbcopy on macOS, clip on Windows, wl-copy then xclip on Linux, else none", () => {
  expect(clipboardCommand({ platform: "darwin", env: {}, has: () => true })).toEqual(["pbcopy"])
  expect(clipboardCommand({ platform: "darwin", env: {}, has: () => false })).toBeNull()
  expect(clipboardCommand({ platform: "win32", env: {}, has: () => false })).toEqual(["cmd", "/c", "clip"])
  expect(clipboardCommand({ platform: "linux", env: {}, has: (b) => b === "wl-copy" })).toEqual(["wl-copy"])
  expect(clipboardCommand({ platform: "linux", env: {}, has: (b) => b === "xclip" })).toEqual([
    "xclip",
    "-selection",
    "clipboard",
  ])
  expect(clipboardCommand({ platform: "linux", env: {}, has: (b) => b === "xsel" })).toEqual([
    "xsel",
    "--clipboard",
    "--input",
  ])
  expect(clipboardCommand({ platform: "linux", env: {}, has: () => false })).toBeNull()
})

test("batch keys: the marked records get one wh command; y copies an agent prompt", () => {
  const d = fixture()
  // work records only: the fixture's recipe joins other tests, not this batch
  const records = items("records", d, opts).filter((i) => i.search && !i.search.includes("housekeeping"))
  const [, quiet] = records
  const wh = ["/bun", "/cli.ts"]
  const withWh = ctx({ wh })
  const copy = ctx({ wh, has: (b) => b === "pbcopy", platform: "darwin" })
  expect(recordsPrompt(["flaky-login", "new-cache"])).toContain("flaky-login, new-cache")
  expect(batchFor("records", "y", records, copy)).toMatchObject({
    type: "copied",
    cmd: ["pbcopy"],
    note: "prompt for 2 records copied: paste it into your agent",
  })
  const prompt = batchFor("records", "y", records, copy)
  if (prompt?.type === "copied") {
    expect(prompt.text).toContain("Work these records: flaky-login, new-cache")
    expect(prompt.text).toContain("Nothing is closed without my say-so")
  }
  expect(batchFor("records", "a", records, withWh)).toMatchObject({
    type: "interactive",
    cmd: [...wh, "record", "status", "flaky-login", "new-cache", "archived", "--note", "archived in wh ui"],
    cwd: "/ops",
  })
  expect(batchFor("records", "p", records, withWh)).toMatchObject({
    cmd: [...wh, "record", "status", "flaky-login", "new-cache", "paused"],
  })
  expect(batchFor("records", "K", records, withWh)).toMatchObject({
    cmd: [...wh, "record", "snooze", "flaky-login", "new-cache", "14"],
  })
  expect(batchFor("records", "y", records, ctx({ wh, has: () => false }))).toMatchObject({ type: "message" })
  expect(
    batchFor("records", "y", [quiet ?? (records[0] as Item)], ctx({ wh, has: () => true })),
  ).toMatchObject({
    note: "prompt for 1 record copied: paste it into your agent",
  })
  expect(batchFor("records", "enter", records, withWh)).toBeNull()
  expect(batchFor("records", "a", [], withWh)).toMatchObject({ type: "message" })
})

test("batch keys on Repos: x removes the marked worktrees, y copies their folders", () => {
  const d = fixture()
  const list = items("repos", d, opts)
  const hotfix = list.at(2)
  const wh = ["/bun", "/cli.ts"]
  expect(batchFor("repos", "x", [hotfix ?? (list[0] as Item)], ctx({ wh }))).toMatchObject({
    type: "interactive",
    cmd: [...wh, "wt", "rm", "api/hotfix"],
  })
  expect(batchFor("repos", "x", [list[0], list[1]] as Item[], ctx({ wh }))).toMatchObject({
    type: "message",
    text: expect.stringContaining("none"),
  })
  const copy = ctx({ wh, has: (b) => b === "pbcopy", platform: "darwin" })
  const copied = batchFor("repos", "y", list, copy)
  if (copied?.type === "copied") expect(copied.text).toBe("/ops\n/src/api\n/src/api-hotfix")
  expect(batchFor("repos", "a", list, ctx({ wh }))).toBeNull()
  expect(batchFor("signals", "y", items("signals", d, opts), ctx({ wh }))).toBeNull()
})

test("parseDashboard fills in missing fields; errorLine picks the last message", () => {
  const d = parseDashboard(JSON.stringify({ root: "/x/ops" }))
  expect(d.ops.name).toBe("ops")
  expect(d.checkouts).toEqual([])
  expect(d.doctor).toBeNull()
  expect(d.manual.path).toEndWith("MANUAL.md")
  expect(parseDashboard(JSON.stringify(fixture()))).toEqual(fixture())
  expect(() => parseDashboard("not json")).toThrow()
  expect(() => parseDashboard("null")).toThrow("no JSON object")
  expect(errorLine("warning\nerror: not an ops repo\n", "", 1)).toBe("error: not an ops repo")
  expect(errorLine("", "", 3)).toBe("exited with code 3")
})

test("Serial never runs two refreshes at once and queues one more when asked", async () => {
  let runs = 0
  let release = () => {}
  const serial = new Serial(async () => {
    runs++
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const first = serial.run()
  expect(serial.busy).toBe(true)
  expect(await serial.run()).toBe(false)
  expect(await serial.run({ first: () => Promise.resolve() })).toBe(false)
  void serial.run({ queue: true })
  release()
  await Bun.sleep(1)
  expect(runs).toBe(2)
  release()
  expect(await first).toBe(true)
  expect(serial.busy).toBe(false)
  expect(runs).toBe(2)
})

test("Serial runs a queued full refresh in full, even when a quick one was queued too", async () => {
  const runs: boolean[] = []
  let release = () => {}
  const serial = new Serial(async (full) => {
    runs.push(full)
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const first = serial.run()
  void serial.run({ queue: true, full: true })
  void serial.run({ queue: true })
  release()
  await Bun.sleep(1)
  release()
  await first
  expect(runs).toEqual([false, true])
})

test("the Skills count says how many are skills and how many rows are notices about them", () => {
  const skills = (n: number) => Array.from({ length: n }, () => ({ kind: "skill" }))
  expect(skillCount(skills(3))).toBe("3")
  expect(skillCount([...skills(3), { kind: "registry" }])).toBe("3 · 1 notice")
  expect(skillCount([...skills(3), { kind: "registry" }, { kind: "duplicate" }])).toBe("3 · 2 notices")
  const d = fixture()
  expect(panelTitle("skills", { ...base, data: d, items: items("skills", d, opts) })).toBe(
    ` Skills · ${skillCount(items("skills", d, opts))} `,
  )
})

test("the git state is read again at most every 30 s, and never more than a fifth of the time", () => {
  expect(fullEvery(3, 500)).toBe(FULL_MIN_MS)
  expect(fullEvery(60, 500)).toBe(60_000)
  expect(fullEvery(3, 9000)).toBe(36_000)
})
