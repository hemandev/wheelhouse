import { watch } from "node:fs"
import type { FSWatcher } from "node:fs"
import type { KeyEvent } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { actionFor, batchFor, many } from "./actions.ts"
import type { ActionKey, Context, Launch } from "./actions.ts"
import { Serial, fullEvery } from "./data.ts"
import type { Loader } from "./data.ts"
import { filterItems, items, resolveIndex } from "./rows.ts"
import { geometry } from "./screen.ts"
import type { ViewState } from "./screen.ts"
import { PANES } from "./types.ts"
import type { Dashboard, Pane } from "./types.ts"
import { Screen } from "./view.tsx"

/** Runs what an action asks for; the real one hands the terminal over, tests record the calls. */
export interface Runner {
  /** Run a program in the terminal and wait for it; resolves to an error message or null. */
  interactive: (cmd: string[], cwd: string) => Promise<string | null>
  detached: (cmd: string[], cwd: string) => string | null
  /** Copy text through a clipboard program; an error message, or null when it worked. */
  copy: (cmd: string[], text: string) => string | null
  pick: (path: string) => void
  quit: (code: number) => void
}

export interface AppProps {
  loader: Loader
  runner: Runner
  ctx: Context
  refreshSeconds: number
  /** Watched recursively; a change refreshes at once. */
  watchDir?: string
}

const ACTION_KEYS = new Set<string>(["e", "g", "s", "o", "c", "x", "y", "a", "p", "K", "E", "R"])

/** The keys that act on several marked rows at once, per pane; with nothing marked they take the selected one. */
const BATCH_PANES: Partial<Record<ActionKey, Pane[]>> = {
  y: ["records", "repos"],
  a: ["records"],
  p: ["records"],
  K: ["records"],
  x: ["repos"],
}

type Selection = { id: string | null; index: number }

/** Opening the Repos pane reads the git state again when it is older than this. */
const REPOS_STALE_MS = 15_000

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function App(props: AppProps) {
  const dims = useTerminalDimensions()
  const [data, setData] = createSignal<Dashboard | null>(null)
  const [updated, setUpdated] = createSignal<Date | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [status, setStatus] = createSignal("")
  const [busy, setBusy] = createSignal("")
  const [pane, setPane] = createSignal<Pane>("home")
  const [filters, setFilters] = createSignal<Partial<Record<Pane, string>>>({})
  const [filtering, setFiltering] = createSignal(false)
  const [help, setHelp] = createSignal(false)
  const [onlyChanges, setOnlyChanges] = createSignal(false)
  const [allChecks, setAllChecks] = createSignal(false)
  const [allRepos, setAllRepos] = createSignal(false)
  const [selection, setSelection] = createSignal<Partial<Record<Pane, Selection>>>({})
  const [marks, setMarks] = createSignal<Partial<Record<Pane, string[]>>>({})

  const opts = () => ({ onlyChanges: onlyChanges(), allChecks: allChecks(), allRepos: allRepos() })
  const filter = () => filters()[pane()] ?? ""
  const shown = createMemo(() => {
    const p = pane()
    return p === "home" ? [] : filterItems(items(p, data(), opts()), filter())
  })
  const markedIds = createMemo(() => new Set(marks()[pane()]))
  const markedItems = () => shown().filter((i) => markedIds().has(i.id))
  const selected = createMemo(() => {
    const sel = selection()[pane()]
    return resolveIndex(shown(), sel?.id ?? null, sel?.index ?? 0)
  })

  // When the selected item went away, follow the item that took its place.
  createEffect(() => {
    const i = selected()
    const item = shown()[i]
    const p = pane()
    if (item && selection()[p]?.id !== item.id)
      setSelection((s) => ({ ...s, [p]: { id: item.id, index: i } }))
  })

  const view = createMemo((): ViewState => ({
    pane: pane(),
    data: data(),
    updated: updated(),
    error: error(),
    status: status(),
    busy: busy(),
    filter: filter(),
    filtering: filtering(),
    help: help(),
    pick: props.ctx.pick,
    opts: opts(),
    items: shown(),
    selected: selected(),
    marks: [...markedIds()],
  }))
  const geo = createMemo(() => geometry(dims().width, dims().height))

  // When the git state was last read (a full refresh), and how long that took.
  let fullAt = 0
  let fullMs = 0

  async function load(full: boolean) {
    const started = Date.now()
    try {
      setData(await props.loader.dashboard({ quick: !full }))
      setUpdated(new Date())
      setError(null)
      if (full) {
        fullAt = Date.now()
        fullMs = fullAt - started
      }
    } catch (error_) {
      setError(message(error_))
    }
  }
  const serial = new Serial(load)

  /** Refresh now, git state included, saying so in the header. */
  async function refresh(label = "refreshing…") {
    setBusy((b) => b || label)
    try {
      await serial.run({ queue: true, full: true })
    } finally {
      if (!serial.busy) setBusy("")
    }
  }

  /** The timer's refresh: quick, unless the git state is due (see `fullEvery`). */
  function tick() {
    if (serial.busy) return
    serial.run({ full: Date.now() - fullAt >= fullEvery(props.refreshSeconds, fullMs) })
  }

  async function doctor() {
    try {
      await props.loader.doctor()
      setStatus("doctor done")
    } catch (error_) {
      setError(message(error_))
    }
  }

  async function rerunDoctor() {
    if (serial.busy) {
      setStatus("a refresh is running: try again in a moment")
      return
    }
    setBusy("running doctor…")
    try {
      await serial.run({ first: doctor })
    } finally {
      setBusy("")
    }
  }

  /** Draw the last dashboard built while the first fresh one is built (a few seconds with many worktrees). */
  async function start() {
    const fresh = refresh("loading…")
    const kept = await props.loader.cached?.().catch(() => null)
    // The fresh one may have landed first: then the kept one is not shown at all.
    if (kept && !data()) {
      setData(kept)
      setUpdated(new Date(kept.generatedAt))
      setBusy((b) => (b ? "updating…" : b))
    }
    await fresh
  }

  onMount(() => {
    start()
    const timer = setInterval(tick, Math.max(1, props.refreshSeconds) * 1000)
    let watcher: FSWatcher | undefined
    let debounce: ReturnType<typeof setTimeout> | undefined
    if (props.watchDir) {
      try {
        watcher = watch(props.watchDir, { recursive: true }, () => {
          clearTimeout(debounce)
          debounce = setTimeout(() => serial.run({ queue: true }), 300)
        })
      } catch {
        // no records folder yet: polling still picks changes up
      }
    }
    onCleanup(() => {
      clearInterval(timer)
      clearTimeout(debounce)
      watcher?.close()
    })
  })

  function move(to: (current: number, count: number) => number) {
    const list = shown()
    if (!list.length) return
    const i = Math.max(0, Math.min(list.length - 1, to(selected(), list.length)))
    const item = list[i]
    if (item) setSelection((s) => ({ ...s, [pane()]: { id: item.id, index: i } }))
  }

  function switchPane(p: Pane) {
    setPane(p)
    setFiltering(false)
    setStatus("")
    // The Repos pane is the git state: read it again when it is older than a refresh or two.
    if (p === "repos" && fullAt && Date.now() - fullAt > REPOS_STALE_MS)
      serial.run({ queue: true, full: true })
  }

  async function perform(launch: Launch) {
    if (launch.type === "interactive") {
      const err = await props.runner.interactive(launch.cmd, launch.cwd)
      setStatus(err ?? launch.note ?? "")
      await refresh()
    } else if (launch.type === "detached")
      setStatus(props.runner.detached(launch.cmd, launch.cwd) ?? `opened with ${launch.cmd[0]}`)
    else if (launch.type === "copied") setStatus(props.runner.copy(launch.cmd, launch.text) ?? launch.note)
    else if (launch.type === "pick") {
      props.runner.pick(launch.path)
      props.runner.quit(0)
    } else if (launch.type === "message") setStatus(launch.text)
  }

  function act(key: ActionKey) {
    const ctx = { ...props.ctx, manual: data()?.manual.path }
    const p = pane()
    if (key === "a" && p === "doctor") {
      setAllChecks((v) => !v)
      return
    }
    if (key === "a" && p === "repos") {
      setAllRepos((v) => !v)
      return
    }
    const list = shown()
    if (BATCH_PANES[key]?.includes(p)) {
      const one = list[selected()]
      const targets = markedItems().length ? markedItems() : one ? [one] : []
      const launch = batchFor(p, key, targets, ctx)
      if (launch) {
        perform(launch)
        return
      }
    }
    perform(actionFor(p, key, list[selected()], ctx))
  }

  /** Mark the selected row on a pane that has batch keys; unmarking stays put, marking moves down one. */
  function toggleMark() {
    const p = pane()
    if (!BATCH_PANES.y?.includes(p)) {
      setStatus("marks work on the Repos and Records panes")
      return
    }
    const item = shown()[selected()]
    if (!item) return
    const was = markedIds().has(item.id)
    setMarks((m) => {
      const cur = m[p] ?? []
      return { ...m, [p]: was ? cur.filter((x) => x !== item.id) : [...cur, item.id] }
    })
    setStatus(`${was ? "unmarked" : "marked"}: ${item.name}`)
    if (!was) move((i) => i + 1)
  }

  /** `wh record tidy` marks its suggestions; the user unmarks disagreements, then a batch key acts. */
  async function tidyPreselect() {
    if (pane() !== "records") {
      setStatus("t preselects tidy suggestions on the Records pane")
      return
    }
    if (!props.loader.tidy) {
      setStatus("this kernel has no record tidy")
      return
    }
    if (serial.busy) {
      setStatus("a refresh is running: try again in a moment")
      return
    }
    setBusy("tidying…")
    try {
      const rows = await props.loader.tidy()
      const ids = new Set(rows.map((r) => r.dir))
      const inView = shown().filter((i) => ids.has(i.id))
      setMarks((m) => ({ ...m, records: inView.map((i) => i.id) }))
      if (!rows.length) setStatus("nothing to tidy: every open record had a session recently")
      else {
        const counts = new Map<string, number>()
        for (const r of rows) counts.set(r.suggestion, (counts.get(r.suggestion) ?? 0) + 1)
        const parts = [...counts.entries()].map(([k, n]) => `${n} ${k}`)
        setStatus(
          `tidy: marked ${many(inView.length, "record")} (${parts.join(", ")}) — unmark with space, then y prompt · a archive · p park · K keep`,
        )
      }
    } catch (error_) {
      setError(message(error_))
    } finally {
      setBusy("")
    }
  }

  const page = () => Math.max(1, geo().list.h - 4)

  const keys: Record<string, () => void> = {
    q: () => props.runner.quit(0),
    escape: () => {
      if (filter()) setFilters((f) => ({ ...f, [pane()]: "" }))
      else if (markedIds().size) {
        setMarks((m) => ({ ...m, [pane()]: [] }))
        setStatus("marks cleared")
      } else props.runner.quit(0)
    },
    "?": () => setHelp(true),
    "/": () => {
      if (pane() !== "home") setFiltering(true)
    },
    up: () => move((i) => i - 1),
    k: () => move((i) => i - 1),
    down: () => move((i) => i + 1),
    j: () => move((i) => i + 1),
    home: () => move(() => 0),
    end: () => move((_, n) => n - 1),
    G: () => move((_, n) => n - 1),
    pageup: () => move((i) => i - page()),
    pagedown: () => move((i) => i + page()),
    r: () => (pane() === "doctor" ? rerunDoctor() : refresh()),
    t: () => {
      tidyPreselect()
    },
    d: () => {
      if (pane() === "repos") setOnlyChanges((v) => !v)
    },
    return: () => act("enter"),
    enter: () => act("enter"),
  }

  useKeyboard((key: KeyEvent) => {
    if (help()) {
      setHelp(false)
      return
    }
    if (filtering()) {
      onFilterKey(key)
      return
    }
    if (key.ctrl || key.meta) return
    setStatus("")
    if (key.name === "space" || key.sequence === " ") {
      toggleMark()
      return
    }
    if (key.name === "tab") {
      const i = PANES.indexOf(pane())
      switchPane(PANES[(i + (key.shift ? PANES.length - 1 : 1)) % PANES.length] ?? "home")
      return
    }
    // Printable keys by their character, so G is not g (also when the terminal reports keys as escape codes); the
    // rest by name.
    const printable = key.sequence.length === 1 && key.sequence > " "
    const k = printable
      ? key.sequence
      : key.shift && key.name.length === 1
        ? key.name.toUpperCase()
        : key.name
    if (k >= "1" && k <= "6" && k.length === 1) switchPane(PANES[Number(k) - 1] ?? "home")
    else if (ACTION_KEYS.has(k)) act(k as ActionKey)
    else keys[k]?.()
  })

  function onFilterKey(key: KeyEvent) {
    const p = pane()
    const set = (fn: (s: string) => string) => setFilters((f) => ({ ...f, [p]: fn(f[p] ?? "") }))
    if (key.name === "escape") {
      set(() => "")
      setFiltering(false)
    } else if (key.name === "return" || key.name === "enter") setFiltering(false)
    else if (key.name === "backspace") set((s) => s.slice(0, -1))
    else if (key.name === "up") move((i) => i - 1)
    else if (key.name === "down") move((i) => i + 1)
    else if (!key.ctrl && !key.meta && key.sequence.length === 1 && key.sequence >= " ")
      set((s) => s + key.sequence)
  }

  return <Screen s={view()} geo={geo()} />
}
