/// <reference lib="dom" />
// The web page's script: polls /api/status, fetches /api/state when it changed, and draws the panes. Keys follow the
// terminal UI's where they make sense in a browser (1-6, j/k, /, r, d, a, y). Read only, apart from asking the
// server to refresh or rerun doctor.

import type { Column, ListPane } from "../rows.ts"
import { skillCount } from "../counts.ts"
import type { Line } from "../text.ts"
import type { Pane } from "../types.ts"
import type { WebItem, WebState } from "./state.ts"

const PANES: Pane[] = ["home", "repos", "records", "signals", "skills", "doctor"]
const POLL_MS = 1500

interface Ui {
  pane: Pane
  filters: Partial<Record<Pane, string>>
  selected: Partial<Record<Pane, string>>
  onlyChanges: boolean
  allRepos: boolean
  allChecks: boolean
  message: string
  state: WebState | null
  status: { version: number; updated: string | null; busy: string; error: string | null } | null
}

const ui: Ui = {
  pane: PANES.includes(location.hash.slice(1) as Pane) ? (location.hash.slice(1) as Pane) : "home",
  filters: {},
  selected: {},
  onlyChanges: false,
  allRepos: false,
  allChecks: false,
  message: "",
  state: null,
  status: null,
}

const $ = (id: string) => document.querySelector(`#${id}`) as HTMLElement

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : "")

function line(l: Line): string {
  return l
    .map((s) => {
      const cls = [s.tone ? `t-${s.tone}` : "", s.bg ? `bg-${s.bg}` : "", s.bold ? "b" : ""].filter(Boolean)
      return cls.length ? `<span class="${cls.join(" ")}">${esc(s.text)}</span>` : esc(s.text)
    })
    .join("")
}

// ---- data ----------------------------------------------------------------------------------------------------

async function poll() {
  try {
    const r = await fetch("/api/status", { cache: "no-store" })
    const st = (await r.json()) as NonNullable<Ui["status"]>
    const changed = st.version !== ui.state?.version
    ui.status = st
    if (changed) {
      const s = await fetch("/api/state", { cache: "no-store" })
      ui.state = (await s.json()) as WebState
      draw()
    } else drawChrome()
  } catch {
    ui.status = {
      version: ui.state?.version ?? 0,
      updated: null,
      busy: "",
      error: "the server stopped (wh ui --web)",
    }
    drawChrome()
  }
  setTimeout(poll, POLL_MS)
}

async function post(path: string) {
  const r = await fetch(path, { method: "POST", headers: { "x-wheelhouse": "1" } })
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { message?: string } | null
    say(body?.message ?? `${path}: ${r.status}`)
  }
}

// ---- lists ---------------------------------------------------------------------------------------------------

function visible(p: ListPane): WebItem[] {
  const list = ui.state?.panes[p] ?? []
  const words = (ui.filters[p] ?? "").toLowerCase().split(/\s+/).filter(Boolean)
  return list.filter((i) => {
    if (p === "repos" && !ui.allRepos && i.absent) return false
    if (p === "repos" && ui.onlyChanges && !i.changed) return false
    if (p === "doctor" && !ui.allChecks && i.ok) return false
    return words.every((w) => i.search.includes(w))
  })
}

function selectedItem(p: ListPane, list = visible(p)): WebItem | undefined {
  const id = ui.selected[p]
  return list.find((i) => i.id === id) ?? list[0]
}

const toggleButton = (key: string, on: boolean, label: string) =>
  `<button data-toggle="${key}" class="${on ? "on" : ""}">${label} <kbd>${key}</kbd></button>`

function toggles(p: ListPane): string {
  if (p === "repos")
    return `${toggleButton("d", ui.onlyChanges, "only changes")}${toggleButton("a", ui.allRepos, "all repos")}`
  if (p === "doctor")
    return `${toggleButton("a", ui.allChecks, "ok checks too")}<button data-doctor>rerun doctor <kbd>r</kbd></button>`
  return ""
}

function table(p: ListPane, list: WebItem[], sel: WebItem | undefined, cols: Column[]): string {
  if (!list.length) {
    const f = ui.filters[p]
    return `<div class="empty">${f ? `nothing matches /${esc(f)}` : "nothing here"}</div>`
  }
  const head = `<tr><th></th>${cols.map((c) => `<th class="${c.align === "right" ? "r" : ""}">${esc(c.title)}</th>`).join("")}</tr>`
  const rows = list.map((i) => {
    const cells = cols
      .map((c, n) => {
        const tone = i.cellTones?.[n]
        const cls = [tone ? `t-${tone}` : "", c.align === "right" ? "r" : ""].filter(Boolean).join(" ")
        const text = i.cells[n] ?? ""
        return `<td class="${cls}" title="${esc(text)}">${esc(text)}</td>`
      })
      .join("")
    return `<tr data-id="${esc(i.id)}" class="${i === sel ? "sel" : ""}"><td class="icon t-${i.iconTone}">${esc(i.icon)}</td>${cells}</tr>`
  })
  // Widths follow the terminal UI's maxima, so the flexible column takes what is left.
  const colgroup = `<colgroup><col style="width:4ch">${cols
    .map((c) => (c.shrink ? "<col>" : `<col style="width:${Math.min(c.max, 32) + 2}ch">`))
    .join("")}</colgroup>`
  return `<table>${colgroup}<thead>${head}</thead><tbody>${rows.join("")}</tbody></table>`
}

function copyRow(label: string, value: string): string {
  return `<div><code title="${esc(value)}">${esc(value)}</code><button data-copy="${esc(value)}">copy ${esc(label)}</button></div>`
}

function detail(p: ListPane, i: WebItem | undefined): string {
  if (!i) return `<div class="empty">Nothing selected.</div>`
  const dl = i.preview
    .map(([l, v]) => `<dt>${esc(l)}</dt><dd class="${v === "-" ? "t-faint" : ""}">${esc(v)}</dd>`)
    .join("")
  const actions: string[] = []
  if (i.prompt) actions.push(copyRow("prompt", i.prompt))
  if (i.file) actions.push(copyRow("file", i.file))
  if (i.dir) actions.push(copyRow("folder", i.dir))
  if (p === "doctor" && i.preview.some(([l]) => l === "--fix"))
    actions.push(copyRow("command", "wh doctor --fix"))
  return `<dl>${dl}</dl>${actions.length ? `<div class="actions">${actions.join("")}</div>` : ""}`
}

// The pane the list was last drawn for, to keep its scroll position across refreshes.
let drawnPane: Pane | null = null

function drawList(p: ListPane) {
  const st = ui.state
  if (!st) return
  const list = visible(p)
  const sel = selectedItem(p, list)
  const all = st.panes[p].length
  const shown = p === "skills" ? skillCount(list) : String(list.length)
  const count = list.length < all ? `${shown} of ${p === "skills" ? skillCount(st.panes[p]) : all}` : shown
  const git = p === "repos" && st.checkoutsAt ? ` · git ${clock(st.checkoutsAt)}` : ""
  const title = st.tabs.find((t) => t.pane === p)?.title ?? p
  const scrolled = drawnPane === p ? (document.querySelector("#rows")?.scrollTop ?? 0) : 0
  $("main").innerHTML = `<div class="list">
  <section class="box focus"><h2>${esc(title)} <span class="sub">${count}${git}</span></h2>
    <div class="tools"><input id="filter" placeholder="filter  /" value="${esc(ui.filters[p] ?? "")}">${toggles(p)}</div>
    <div class="scroll" id="rows">${table(p, list, sel, st.columns[p])}</div></section>
  <section class="box"><h2 id="dtitle"></h2><div class="detail" id="detail"></div></section>
</div>`
  drawnPane = p
  $("rows").scrollTop = scrolled
  drawDetail(p, sel)
}

function drawDetail(p: ListPane, sel: WebItem | undefined) {
  $("dtitle").textContent = sel?.name ?? "Details"
  $("detail").innerHTML = detail(p, sel)
}

/** Move the selection without redrawing the list: a long list stays where it was scrolled. */
function select(p: ListPane, item: WebItem) {
  ui.selected[p] = item.id
  const rows = document.querySelector("#rows")
  if (!rows) return
  rows.querySelector("tr.sel")?.classList.remove("sel")
  const tr = rows.querySelector(`tr[data-id="${CSS.escape(item.id)}"]`)
  tr?.classList.add("sel")
  tr?.scrollIntoView({ block: "nearest" })
  drawDetail(p, item)
}

// ---- home ----------------------------------------------------------------------------------------------------

function drawHome() {
  drawnPane = "home"
  const home = ui.state?.home
  if (!home) {
    $("main").innerHTML = `<div class="empty">loading…</div>`
    return
  }
  const tiles = home.tiles
    .map(
      (t) =>
        `<div class="tile" style="border-color:${t.tone === "faint" ? "var(--border)" : `var(--tone-${t.tone})`}"><b class="t-${t.tone}">${esc(t.value)}</b><span>${esc(t.label)}</span></div>`,
    )
    .join("")
  const panel = (i: number) => {
    const p = home.panels[i]
    if (!p) return ""
    const border = p.tone ? ` style="border-color:var(--tone-${p.tone})"` : ""
    return `<section class="box panel"${border}><h2>${esc(p.title)}</h2><pre>${p.lines.map(line).join("\n")}</pre></section>`
  }
  // The terminal UI's order: In short and Open work on the left, Needs attention and Notes on the right.
  $("main").innerHTML = `<div class="home"><div class="tiles">${tiles}</div>
  <div class="cols"><div>${panel(0)}${panel(2)}</div><div>${panel(1)}${panel(3)}</div></div></div>`
}

// ---- chrome --------------------------------------------------------------------------------------------------

function drawChrome() {
  const st = ui.state
  const s = ui.status
  if (st?.ops) {
    $("ops").textContent = st.ops.name ?? ""
    $("pills").innerHTML =
      `<span class="pill">${esc(st.ops.mode)}</span> <span class="pill">kernel ${esc(st.ops.version || "?")}</span>`
  }
  const status = $("status")
  if (s?.busy) status.innerHTML = `<span class="t-warn">◌</span> ${esc(s.busy)}`
  else if (s?.error) status.innerHTML = `<span class="t-fail">✗</span> refresh failed`
  else if (s?.updated) status.innerHTML = `<span class="t-ok">●</span> updated ${clock(s.updated)}`
  $("tabs").innerHTML = (st?.tabs ?? PANES.map((p) => ({ pane: p, title: p, badge: [] })))
    .map(
      (t, i) =>
        `<a href="#${t.pane}" class="${t.pane === ui.pane ? "on" : ""}"><span class="n">${i + 1}</span>${esc(t.title)}${line(t.badge)}</a>`,
    )
    .join("")
  const err = s?.error ? `<span class="err">✗ ${esc(s.error)}</span>` : ""
  const msg = ui.message ? `<span class="msg">● ${esc(ui.message)}</span>` : ""
  $("footer").innerHTML =
    err ||
    msg ||
    [
      ["1-6", "panes"],
      ["j k", "move"],
      ["/", "filter"],
      ["y", "copy"],
      ["r", ui.pane === "doctor" ? "rerun doctor" : "refresh"],
    ]
      .map(([k, l]) => `<span><kbd>${k}</kbd> ${l}</span>`)
      .join("")
}

function draw() {
  drawChrome()
  if (ui.pane === "home") drawHome()
  else drawList(ui.pane)
}

let messageTimer: ReturnType<typeof setTimeout> | undefined
function say(text: string) {
  ui.message = text
  drawChrome()
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => {
    ui.message = ""
    drawChrome()
  }, 4000)
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    say(`copied: ${text}`)
  } catch {
    say("the browser did not allow copying")
  }
}

// ---- input ---------------------------------------------------------------------------------------------------

function setPane(p: Pane) {
  ui.pane = p
  if (location.hash.slice(1) !== p) history.replaceState(null, "", `#${p}`)
  draw()
}

function move(to: (i: number, n: number) => number) {
  const p = ui.pane
  if (p === "home") return
  const list = visible(p)
  if (!list.length) return
  const cur = Math.max(0, list.indexOf(selectedItem(p, list) as WebItem))
  const next = list[Math.max(0, Math.min(list.length - 1, to(cur, list.length)))]
  if (next) select(p, next)
}

function toggle(key: string) {
  if (ui.pane === "repos" && key === "d") ui.onlyChanges = !ui.onlyChanges
  else if (ui.pane === "repos" && key === "a") ui.allRepos = !ui.allRepos
  else if (ui.pane === "doctor" && key === "a") ui.allChecks = !ui.allChecks
  else return
  draw()
}

function refresh() {
  if (ui.pane === "doctor") post("/api/doctor")
  else post("/api/refresh")
}

function copySelected() {
  const p = ui.pane
  if (p === "home") return
  const i = selectedItem(p)
  const text = i?.prompt ?? i?.file ?? i?.dir
  if (text) copy(text)
  else say("nothing to copy for this row")
}

window.addEventListener("hashchange", () => {
  const p = location.hash.slice(1) as Pane
  if (PANES.includes(p) && p !== ui.pane) setPane(p)
})

document.addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement
  if (t.id !== "filter" || ui.pane === "home") return
  ui.filters[ui.pane] = t.value
  const at = t.selectionStart
  drawList(ui.pane)
  const again = $("filter") as HTMLInputElement
  again.focus()
  again.setSelectionRange(at, at)
})

document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement
  const row = t.closest("tr[data-id]") as HTMLElement | null
  if (row && ui.pane !== "home") {
    const item = visible(ui.pane).find((i) => i.id === row.dataset.id)
    if (item) select(ui.pane, item)
    return
  }
  const b = t.closest("button") as HTMLButtonElement | null
  if (!b) return
  if (b.id === "refresh") post("/api/refresh")
  else if (b.dataset.copy !== undefined) copy(b.dataset.copy)
  else if (b.dataset.toggle) toggle(b.dataset.toggle)
  else if (b.dataset.doctor !== undefined) post("/api/doctor")
})

document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement
  if (t.id === "filter") {
    if (e.key === "Escape") {
      ui.filters[ui.pane] = ""
      ;(t as HTMLInputElement).blur()
      draw()
    } else if (e.key === "Enter") (t as HTMLInputElement).blur()
    else if (e.key === "ArrowDown") move((i) => i + 1)
    else if (e.key === "ArrowUp") move((i) => i - 1)
    else return
    e.preventDefault()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey || t.tagName === "INPUT") return
  const k = e.key
  const page = Math.max(1, Math.floor(($("rows")?.clientHeight ?? 600) / 24) - 1)
  const act: Record<string, () => void> = {
    j: () => move((i) => i + 1),
    ArrowDown: () => move((i) => i + 1),
    k: () => move((i) => i - 1),
    ArrowUp: () => move((i) => i - 1),
    Home: () => move(() => 0),
    End: () => move((_, n) => n - 1),
    G: () => move((_, n) => n - 1),
    PageDown: () => move((i) => i + page),
    PageUp: () => move((i) => i - page),
    "/": () => ($("filter") as HTMLInputElement | null)?.focus(),
    Escape: () => {
      if (ui.pane !== "home" && ui.filters[ui.pane]) {
        ui.filters[ui.pane] = ""
        draw()
      }
    },
    r: refresh,
    d: () => toggle("d"),
    a: () => toggle("a"),
    y: copySelected,
    Tab: () => {
      const i = PANES.indexOf(ui.pane)
      setPane(PANES[(i + (e.shiftKey ? PANES.length - 1 : 1)) % PANES.length] ?? "home")
    },
  }
  if (k >= "1" && k <= "6" && k.length === 1) setPane(PANES[Number(k) - 1] ?? "home")
  else if (act[k]) act[k]()
  else return
  e.preventDefault()
})

draw()
poll()
