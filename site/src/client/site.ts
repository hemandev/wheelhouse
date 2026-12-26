// The site's one script, loaded on every page: theme toggle, the search palette (Cmd/Ctrl+K or /), the search
// page, the home page's filters, the list pages' filter bar and the activity range. Pages read fine without it;
// it only adds to them.

// The search itself lives in search-core.ts, the list filters in list-state.ts, shared with the tests.
import { applyState, DEFAULT_STATE, readState, writeState } from "./list-state.ts"
import type { ListState, Row, StatusFilter } from "./list-state.ts"
import { createEngine, escapeHtml, hitHref, mark, matchRecords, partLabel, search } from "./search-core.ts"
import type { Engine, Hit, SearchIndex } from "./search-core.ts"

declare global {
  interface Window {
    __whSearch?: SearchIndex
  }
}

const root = document.documentElement
const rel = root.dataset.rel ?? ""
const $ = <T extends Element>(sel: string, el: ParentNode = document) => el.querySelector<T>(sel)
const $$ = <T extends Element>(sel: string, el: ParentNode = document) => [...el.querySelectorAll<T>(sel)]

// ---------------------------------------------------------------------------------------------------- theme

function systemDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
}

function currentTheme(): "light" | "dark" {
  const t = root.dataset.theme
  if (t === "light" || t === "dark") return t
  return systemDark() ? "dark" : "light"
}

function setupTheme() {
  const btn = $<HTMLButtonElement>(".theme-toggle")
  if (!btn) return
  const label = () => {
    const next = currentTheme() === "dark" ? "light" : "dark"
    btn.setAttribute("aria-label", `Switch to ${next} theme`)
    btn.title = `Switch to ${next} theme`
    btn.dataset.current = currentTheme()
  }
  btn.hidden = false
  label()
  btn.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark"
    root.dataset.theme = next
    try {
      if (next === (systemDark() ? "dark" : "light")) localStorage.removeItem("wh-theme")
      else localStorage.setItem("wh-theme", next)
    } catch {
      // Storage may be off (file://, private mode); the choice lasts for this page.
    }
    label()
  })
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", label)
}

// ---------------------------------------------------------------------------------------------------- search

// ---------------------------------------------------------------------------------------------------- search glue

let loading: Promise<Engine> | null = null

const EMPTY: SearchIndex = { v: 2, records: [], parts: [] }

// The index is a script, not JSON, so it loads from file:// too. It loads on the first search, not with the page.
function loadEngine(): Promise<Engine> {
  loading ??= new Promise<SearchIndex>((resolve) => {
    if (window.__whSearch) {
      resolve(window.__whSearch)
      return
    }
    const s = document.createElement("script")
    s.src = `${rel}assets/search-index.js`
    s.addEventListener("load", () => resolve(window.__whSearch ?? EMPTY))
    s.addEventListener("error", () => resolve(EMPTY))
    document.head.append(s)
  }).then((index) => createEngine(index?.v === 2 ? index : EMPTY))
  return loading
}

/** "Session 02 · check the mount · 3 sessions match": where the best match is, when it is not the record. */
function whereLine(h: Hit): string {
  const label = partLabel(h.best)
  const more = h.sessions > 1 ? `${h.sessions} sessions match` : ""
  return [label, more].filter(Boolean).join(" · ")
}

function renderHits(list: HTMLElement, hits: Hit[], active = -1) {
  list.innerHTML = hits
    .map((h, i) => {
      const where = whereLine(h)
      return `<li${i === active ? ' class="is-active"' : ""} id="hit-${i}" role="option" aria-selected="${i === active}">
  <a href="${rel}${hitHref(h)}">
    <span class="hit-top"><span class="hit-kind">${escapeHtml(h.rec.k)}</span>${h.rec.st && h.rec.st !== "open" ? `<span class="pill pill-${escapeHtml(h.rec.st)}">${escapeHtml(h.rec.st)}</span>` : ""}<span class="hit-date">${escapeHtml(h.best.d || h.rec.d)}</span></span>
    <span class="hit-title">${mark(h.rec.t, h.terms)}</span>
    ${where ? `<span class="hit-where">${escapeHtml(where)}</span>` : ""}
    ${h.snippet ? `<span class="hit-snippet">${mark(h.snippet, h.terms)}</span>` : ""}
  </a></li>`
    })
    .join("")
}

// ---------------------------------------------------------------------------------------------------- palette

let palette: HTMLDialogElement | null = null

function buildPalette(): HTMLDialogElement {
  const d = document.createElement("dialog")
  d.className = "palette"
  d.setAttribute("aria-label", "Search")
  d.innerHTML = `<form method="dialog" class="palette-box" role="search">
  <div class="palette-input">
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m13 13 4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
    <input type="search" placeholder="Search records and sessions · @sam is:open type:report" aria-label="Search records and sessions" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="palette-results" aria-autocomplete="list">
    <kbd>Esc</kbd>
  </div>
  <ol class="palette-results results" id="palette-results" role="listbox"></ol>
  <p class="palette-empty" hidden>No matches.</p>
  <p class="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><a href="${rel}search/index.html">Full search</a></p>
</form>`
  document.body.append(d)
  const input = $<HTMLInputElement>("input", d)
  const list = $<HTMLOListElement>(".palette-results", d)
  const empty = $<HTMLParagraphElement>(".palette-empty", d)
  if (!input || !list || !empty) return d
  let hits: Hit[] = []
  let active = 0
  const update = async () => {
    const engine = await loadEngine()
    hits = search(engine, input.value, 12)
    active = 0
    renderHits(list, hits, active)
    empty.hidden = !input.value.trim() || hits.length > 0
    input.setAttribute("aria-activedescendant", hits.length ? "hit-0" : "")
  }
  const move = (by: number) => {
    if (!hits.length) return
    active = (active + by + hits.length) % hits.length
    renderHits(list, hits, active)
    input.setAttribute("aria-activedescendant", `hit-${active}`)
    $(`#hit-${active}`, d)?.scrollIntoView({ block: "nearest" })
  }
  input.addEventListener("input", () => {
    update().catch(() => null)
  })
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") {
      ev.preventDefault()
      move(1)
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault()
      move(-1)
    } else if (ev.key === "Enter") {
      ev.preventDefault()
      const h = hits[active]
      if (h) window.location.href = `${rel}${hitHref(h)}`
    }
  })
  d.addEventListener("click", (ev) => {
    if (ev.target === d) d.close()
  })
  return d
}

function openPalette() {
  palette ??= buildPalette()
  if (!palette.open) palette.showModal()
  const input = $<HTMLInputElement>("input", palette)
  input?.select()
  loadEngine().catch(() => null)
}

function setupPalette() {
  for (const a of $$<HTMLAnchorElement>("[data-palette-open]")) {
    a.addEventListener("click", (ev) => {
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || document.body.dataset.page === "search") return
      ev.preventDefault()
      openPalette()
    })
  }
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  if (!mac)
    for (const k of $$<HTMLElement>(".search-kbd, .footer-hint kbd:first-child")) k.textContent = "Ctrl"
  if (!mac) {
    const sk = $<HTMLElement>(".search-kbd")
    if (sk) sk.textContent = "Ctrl K"
  }
  document.addEventListener("keydown", (ev) => {
    const typing = ev.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)
    if ((ev.key === "k" || ev.key === "K") && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      openPalette()
    } else if (ev.key === "/" && !typing && !ev.metaKey && !ev.ctrlKey) {
      ev.preventDefault()
      openPalette()
    }
  })
}

// ---------------------------------------------------------------------------------------------------- search page

function setupSearchPage() {
  const form = $<HTMLFormElement>(".search-form")
  const input = $<HTMLInputElement>("#q")
  const list = $<HTMLOListElement>("#search-results")
  const status = $<HTMLParagraphElement>(".search-status")
  const fallback = $<HTMLElement>(".search-fallback")
  if (!form || !input || !list || !status) return
  document.body.dataset.page = "search"
  form.hidden = false
  const q = new URLSearchParams(window.location.search).get("q") ?? ""
  input.value = q
  const update = async () => {
    const engine = await loadEngine()
    const query = input.value.trim()
    const hits = search(engine, query, 50)
    renderHits(list, hits)
    // With no query, the list of every record (the no-JavaScript fallback) stays as the starting point.
    if (fallback) fallback.hidden = query !== ""
    status.textContent = query
      ? `${hits.length} ${hits.length === 1 ? "record matches" : "records match"}`
      : "Every record, most recent first:"
    const url = new URL(window.location.href)
    if (query) url.searchParams.set("q", query)
    else url.searchParams.delete("q")
    if (url.protocol !== "file:") history.replaceState(null, "", url)
  }
  form.addEventListener("submit", (ev) => ev.preventDefault())
  input.addEventListener("input", () => {
    update().catch(() => null)
  })
  update().catch(() => null)
  input.focus()
}

// ---------------------------------------------------------------------------------------------------- filters

function setupFilters() {
  const section = $<HTMLElement>("[data-filterable]")
  const bar = section && $<HTMLElement>(".filters", section)
  if (!section || !bar) return
  bar.hidden = false
  let kind = ""
  let author = ""
  const apply = () => {
    let shown = 0
    for (const g of $$<HTMLElement>("[data-group]", section)) {
      let n = 0
      for (const row of $$<HTMLElement>(".row", g)) {
        const ok = (!kind || row.dataset.kind === kind) && (!author || row.dataset.author === author)
        row.hidden = !ok
        if (ok) n++
      }
      g.hidden = n === 0
      const count = $<HTMLElement>(".count", g)
      if (count) count.textContent = String(n)
      shown += n
    }
    const empty = $<HTMLElement>(".filter-empty", section)
    if (empty) empty.hidden = shown > 0
  }
  bar.addEventListener("click", (ev) => {
    const b = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>("[data-filter-kind]") : null
    if (!b) return
    kind = b.dataset.filterKind ?? ""
    for (const o of $$<HTMLButtonElement>("[data-filter-kind]", bar))
      o.setAttribute("aria-pressed", String(o === b))
    apply()
  })
  const sel = $<HTMLSelectElement>("[data-filter-author]", bar)
  sel?.addEventListener("change", () => {
    author = sel.value
    apply()
  })
}

// ---------------------------------------------------------------------------------------------------- list pages

const ME_KEY = "wh-me"

function remembered(): string {
  try {
    return localStorage.getItem(ME_KEY) ?? ""
  } catch {
    return ""
  }
}

function remember(name: string) {
  try {
    if (name) localStorage.setItem(ME_KEY, name)
    else localStorage.removeItem(ME_KEY)
  } catch {
    // Storage may be off (file://, private mode); the choice lasts for this page.
  }
}

const offered = (sel: HTMLSelectElement | null, v: string) =>
  !v || Boolean(sel && [...sel.options].some((o) => o.value === v))

/** The Investigations and Workstreams pages: search box, status chips, person, ticket and sort, kept in the URL. */
function setupList() {
  const section = $<HTMLElement>("[data-list]")
  const bar = section && $<HTMLElement>(".list-bar", section)
  if (!section || !bar) return
  const els = $$<HTMLElement>(".row[data-path]", section)
  const rows: Row[] = els.map((el, i) => ({
    path: el.dataset.path ?? "",
    status: el.dataset.status ?? "",
    people: (el.dataset.people ?? "").split("|").filter(Boolean),
    refs: (el.dataset.refs ?? "").split(" ").filter(Boolean),
    created: el.dataset.created ?? "",
    sessions: Number(el.dataset.sessions ?? 0),
    order: Number(el.dataset.order ?? i),
  }))
  const elOf = new Map(rows.map((r, i) => [r, els[i] as HTMLElement]))
  const input = $<HTMLInputElement>("[data-list-q]", bar)
  const by = $<HTMLSelectElement>("[data-list-by]", bar)
  const mePick = $<HTMLSelectElement>("[data-list-me]", bar)
  const ref = $<HTMLSelectElement>("[data-list-ref]", bar)
  const sort = $<HTMLSelectElement>("[data-list-sort]", bar)
  const count = $<HTMLElement>(".list-count", section)
  const empty = $<HTMLElement>(".list-empty", section)
  const chips = $$<HTMLButtonElement>("[data-list-status]", bar)
  const mineOption = by && $<HTMLOptionElement>('option[value="mine"]', by)
  const changeOption = by && $<HTMLOptionElement>('option[value="__me"]', by)

  let state: ListState = readState(window.location.search)
  let me = remembered()
  let picking = false
  let hits: Map<string, Hit> | null = null
  let searched = ""

  // A value a select does not offer (an old link, a person no longer on the page) is dropped, not half-applied.
  if (!offered(by, state.by)) state.by = ""
  if (!offered(ref, state.ref)) state.ref = ""

  const syncControls = () => {
    if (input && input.value !== state.q) input.value = state.q
    for (const c of chips) c.setAttribute("aria-pressed", String(c.dataset.listStatus === state.status))
    if (by) by.value = state.by
    if (ref) ref.value = state.ref
    if (sort) sort.value = state.sort
    if (mineOption) mineOption.textContent = me ? `Mine (${me})` : "Mine…"
    if (changeOption) changeOption.hidden = !me
    if (mePick) {
      mePick.hidden = !(state.by === "mine" && (!me || picking))
      mePick.value = me
    }
  }

  const matchLine = (el: HTMLElement, h: Hit | undefined) => {
    let line = $<HTMLElement>(".row-match", el)
    if (!h || (!h.snippet && h.best.y === "r")) {
      line?.remove()
      return
    }
    if (!line) {
      line = document.createElement("p")
      line.className = "row-match"
      $(".row-main", el)?.append(line)
    }
    const where = whereLine(h)
    line.innerHTML = `${where ? `<a href="${rel}${escapeHtml(h.best.u)}">${escapeHtml(where)}</a> ` : ""}${h.snippet ? `<span>${mark(h.snippet, h.terms)}</span>` : ""}`
  }

  const render = () => {
    const matches = state.q.trim() && hits ? new Set(hits.keys()) : null
    const { shown, counts } = applyState(rows, state, { me, matches })
    const visible = new Set(shown)
    for (const r of rows) (elOf.get(r) as HTMLElement).hidden = !visible.has(r)
    // Reorder within each list (a grouped page keeps its groups), then hide groups left empty.
    for (const ul of $$<HTMLElement>("ul.rows", section)) {
      for (const r of shown) {
        const el = elOf.get(r) as HTMLElement
        if (el.parentElement === ul) ul.append(el)
      }
    }
    for (const g of $$<HTMLElement>("[data-group]", section)) {
      const n = $$<HTMLElement>(".row[data-path]", g).filter((el) => !el.hidden).length
      g.hidden = n === 0
      const c = $<HTMLElement>(".count", g)
      if (c) c.textContent = String(n)
    }
    for (const r of rows) matchLine(elOf.get(r) as HTMLElement, matches ? hits?.get(r.path) : undefined)
    for (const c of chips) {
      const n = $<HTMLElement>(".count", c)
      if (n) n.textContent = String(counts[c.dataset.listStatus as StatusFilter] ?? 0)
    }
    if (count) {
      count.hidden = false
      count.textContent = `${shown.length} of ${rows.length}`
    }
    if (empty) empty.hidden = shown.length > 0
    const url = new URL(window.location.href)
    url.search = writeState(state)
    try {
      if (url.href !== window.location.href) history.replaceState(null, "", url)
    } catch {
      // file:// may refuse; the filters still apply.
    }
  }

  const refresh = async () => {
    const q = state.q.trim()
    if (q && q !== searched) {
      if (count) count.textContent = "Searching…"
      const engine = await loadEngine()
      const found = matchRecords(engine, q)
      hits = new Map([...found.values()].map((h) => [h.rec.u, h]))
      searched = q
      // A newer query may have arrived while the index loaded.
      if (state.q.trim() !== q) return refresh()
    }
    if (!q) {
      hits = null
      searched = ""
    }
    render()
  }

  const update = (patch: Partial<ListState>) => {
    state = { ...state, ...patch }
    syncControls()
    refresh().catch(() => render())
  }

  let timer = 0
  input?.addEventListener("input", () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => update({ q: input.value }), 120)
  })
  input?.addEventListener("focus", () => {
    loadEngine().catch(() => null)
  })
  bar.addEventListener("click", (ev) => {
    const b = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>("[data-list-status]") : null
    if (b) update({ status: (b.dataset.listStatus as StatusFilter) ?? DEFAULT_STATE.status })
  })
  by?.addEventListener("change", () => {
    if (by.value === "__me") {
      picking = true
      update({ by: "mine" })
      mePick?.focus()
      return
    }
    picking = false
    update({ by: by.value })
    if (by.value === "mine" && !me) mePick?.focus()
  })
  mePick?.addEventListener("change", () => {
    me = mePick.value
    remember(me)
    picking = false
    update({ by: "mine" })
  })
  ref?.addEventListener("change", () => update({ ref: ref.value }))
  sort?.addEventListener("change", () => update({ sort: sort.value as ListState["sort"] }))
  const clear = () => {
    picking = false
    // Back to the defaults; when nothing is active, to everything, so the button always shows something.
    const none = applyState(rows, DEFAULT_STATE, { me }).shown.length === 0
    update({ ...DEFAULT_STATE, status: none ? "all" : DEFAULT_STATE.status })
    input?.focus()
  }
  for (const b of $$<HTMLButtonElement>("[data-list-clear]", section)) b.addEventListener("click", clear)

  bar.hidden = false
  syncControls()
  refresh().catch(() => render())
}

function setupRange() {
  const seg = $<HTMLElement>(".segmented")
  if (!seg) return
  seg.hidden = false
  const apply = (days: number) => {
    let shown = 0
    for (const d of $$<HTMLElement>(".day")) {
      const ok = Number(d.dataset.age) <= days
      d.hidden = !ok
      if (ok) shown++
    }
    const empty = $<HTMLElement>(".range-empty")
    if (empty) empty.hidden = shown > 0
    for (const b of $$<HTMLButtonElement>("[data-range]", seg))
      b.setAttribute("aria-pressed", String(Number(b.dataset.range) === days))
  }
  for (const b of $$<HTMLButtonElement>("[data-range]", seg))
    b.addEventListener("click", () => apply(Number(b.dataset.range)))
  apply(7)
}

setupTheme()
setupPalette()
setupSearchPage()
setupFilters()
setupList()
setupRange()
