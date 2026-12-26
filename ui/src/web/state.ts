// What the web page shows, as one JSON object: the same rows, tiles and panels as the terminal UI (rows.ts,
// home.ts), built from the same dashboard. Pure. Lists carry every row; the page applies the toggles (only changes,
// all repos, ok checks) and the filter itself, from the flags here.

import { panels, tiles } from "../home.ts"
import type { Panel, Tile } from "../home.ts"
import { COLUMNS, items } from "../rows.ts"
import type { Column, Item, ListPane } from "../rows.ts"
import { tabBadge } from "../screen.ts"
import type { Seg } from "../text.ts"
import { PANES, PANE_TITLES } from "../types.ts"
import type { Dashboard, Pane } from "../types.ts"

export interface WebItem extends Item {
  /** Repos: has uncommitted changes. */
  changed?: boolean
  /** Doctor: an ok check (hidden unless asked for). */
  ok?: boolean
  /** Records: the prompt that continues it in an agent session. */
  prompt?: string
}

export interface WebState {
  /** Bumped on every refresh that changed something; the page polls /api/version for it. */
  version: number
  /** When the dashboard was last built, and when its git state was read. */
  updated: string | null
  checkoutsAt: string | null
  busy: string
  error: string | null
  ops: Dashboard["ops"] | null
  root: string
  manual: string | null
  tabs: { pane: Pane; title: string; badge: Seg[] }[]
  columns: Record<ListPane, Column[]>
  panes: Record<ListPane, WebItem[]>
  home: { tiles: Tile[]; panels: Panel[] } | null
}

const LIST_PANES = PANES.filter((p): p is ListPane => p !== "home")

/** Width the Home panels are laid out for: the page wraps nothing inside them, so this is their widest line. */
const HOME_WIDTH = 96

const ALL = { onlyChanges: false, allChecks: true, allRepos: true }

export function webState(
  d: Dashboard | null,
  meta: { version: number; updated: Date | null; busy: string; error: string | null },
): WebState {
  const changed = new Set((d?.checkouts ?? []).filter((c) => c.changes > 0).map((c) => c.id))
  const panes = Object.fromEntries(
    LIST_PANES.map((p) => [
      p,
      items(p, d, ALL).map((i): WebItem => {
        if (p === "repos") return { ...i, changed: changed.has(i.id) }
        // A check's row is in the ok tone exactly when its state is ok (ids may carry a #2 suffix).
        if (p === "doctor") return { ...i, ok: i.tone === "ok" }
        if (p === "records" && i.slug) return { ...i, prompt: `continue ${i.slug}` }
        return i
      }),
    ]),
  ) as Record<ListPane, WebItem[]>
  let home: WebState["home"] = null
  if (d) {
    const p = panels(d, HOME_WIDTH)
    home = { tiles: tiles(d), panels: [p.short, p.attention, p.work, p.notes] }
  }
  return {
    version: meta.version,
    updated: meta.updated?.toISOString() ?? null,
    checkoutsAt: d?.checkoutsAt || null,
    busy: meta.busy,
    error: meta.error,
    ops: d?.ops ?? null,
    root: d?.root ?? "",
    manual: d?.manual.exists ? d.manual.path : null,
    tabs: PANES.map((p) => ({ pane: p, title: PANE_TITLES[p], badge: tabBadge(p, d) })),
    columns: COLUMNS,
    panes,
    home,
  }
}
