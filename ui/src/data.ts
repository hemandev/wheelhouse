// Getting data: run `wh dashboard --json` (and `wh doctor --json`) through the kernel's CLI, one at a time.

import { join } from "node:path"
import type { Dashboard } from "./types.ts"

export interface Loader {
  /** `quick`: reuse the last build's git state (`wh dashboard --json --quick`), so it takes no `git status`. */
  dashboard: (opts?: { quick?: boolean }) => Promise<Dashboard>
  /** The last dashboard built (`wh dashboard --json --cached`), to draw at once; null when there is none. */
  cached?: () => Promise<Dashboard | null>
  /** Rerun doctor; its report lands in the next dashboard. */
  doctor: () => Promise<void>
  /** `wh record tidy --json`: rows to pre-mark in the Records pane. Absent in an older kernel. */
  tidy?: () => Promise<TidyRow[]>
}

/** One row of `wh record tidy --json`. */
export interface TidyRow {
  dir: string
  status: string
  idle: number
  suggestion: string
  why: string
}

/** Parse `wh dashboard --json`, filling in what an older or partial kernel leaves out. */
export function parseDashboard(text: string): Dashboard {
  const raw = JSON.parse(text) as Partial<Dashboard> | null
  if (!raw || typeof raw !== "object") throw new Error("wh dashboard printed no JSON object")
  const root = String(raw.root ?? "")
  return {
    generatedAt: String(raw.generatedAt ?? new Date().toISOString()),
    checkoutsAt: String(raw.checkoutsAt ?? raw.generatedAt ?? ""),
    root,
    ops: {
      name: raw.ops?.name ?? (root.split(/[\\/]/).pop() || "ops"),
      mode: raw.ops?.mode ?? "solo",
      version: raw.ops?.version ?? "",
      isOpsRepo: raw.ops?.isOpsRepo ?? false,
      source: raw.ops?.source ?? "",
    },
    manual: {
      exists: raw.manual?.exists ?? false,
      path: raw.manual?.path ?? join(root, "MANUAL.md"),
      inShort: raw.manual?.inShort ?? "",
      tools: raw.manual?.tools ?? {},
    },
    // A kernel before notCloned marked a url: repo with no standing worktree only by its placeholder path.
    checkouts: (raw.checkouts ?? []).map((c) =>
      c.notCloned === undefined && c.kind === "repo" && !c.exists && c.path.endsWith("(not mirrored yet)")
        ? { ...c, notCloned: true }
        : c,
    ),
    records: (raw.records ?? []).map((r) => ({
      ...r,
      shared: r.shared ?? true,
      authors: r.authors ?? [],
      worktrees: r.worktrees ?? [],
    })),
    signals: raw.signals ?? [],
    skills: raw.skills ?? [],
    registry: raw.registry ?? [],
    duplicates: raw.duplicates ?? [],
    doctor: raw.doctor ?? null,
    notes: raw.notes ?? [],
  }
}

/** The last non-empty line of a failed command's output, for the status line. */
export function errorLine(stderr: string, stdout: string, code: number | null): string {
  const lines = `${stderr}\n${stdout}`.split("\n").map((l) => l.trim())
  const last = lines.findLast(Boolean)
  return last ?? `exited with code ${code ?? "?"}`
}

async function runWh(bun: string, root: string, args: string[], timeoutMs: number) {
  const proc = Bun.spawn([bun, join(root, "src", "cli.ts"), ...args], {
    cwd: root,
    env: { ...process.env, WHEELHOUSE_ROOT: root },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, code }
}

export function whLoader(bun: string, root: string, timeoutMs = 60_000): Loader {
  return {
    async dashboard(opts = {}) {
      let r = await runWh(bun, root, ["dashboard", "--json", ...(opts.quick ? ["--quick"] : [])], timeoutMs)
      // An older kernel has no --quick (a usage error, exit 2): build it in full.
      if (opts.quick && r.code === 2) r = await runWh(bun, root, ["dashboard", "--json"], timeoutMs)
      if (r.code !== 0) throw new Error(`wh dashboard: ${errorLine(r.stderr, r.stdout, r.code)}`)
      return parseDashboard(r.stdout)
    },
    async cached() {
      // An older kernel has no --cached: it fails on the flag, and the UI simply waits for the first build.
      const r = await runWh(bun, root, ["dashboard", "--json", "--cached"], 10_000).catch(() => null)
      if (!r || r.code !== 0) return null
      try {
        return parseDashboard(r.stdout)
      } catch {
        return null
      }
    },
    async doctor() {
      // doctor exits non-zero when a check fails; a printed report is still a successful run.
      const r = await runWh(bun, root, ["doctor", "--json"], timeoutMs)
      try {
        JSON.parse(r.stdout)
      } catch {
        throw new Error(`wh doctor: ${errorLine(r.stderr, r.stdout, r.code)}`)
      }
    },
    async tidy() {
      const r = await runWh(bun, root, ["record", "tidy", "--json"], timeoutMs)
      if (r.code !== 0) throw new Error(`wh record tidy: ${errorLine(r.stderr, r.stdout, r.code)}`)
      return JSON.parse(r.stdout) as TidyRow[]
    },
  }
}

/** The git state is read again on its own at most this often (`git status` in every checkout costs seconds). */
export const FULL_MIN_MS = 30_000

/**
 * How long after the last full refresh (the one that reads every checkout's git state) the next one is due: at
 * least `FULL_MIN_MS`, `refreshSeconds`, and four times what the last one took, so a slow machine spends at most a
 * fifth of its time on it. Quick refreshes fill the gaps every `refreshSeconds`.
 */
export function fullEvery(refreshSeconds: number, lastFullMs: number): number {
  return Math.max(FULL_MIN_MS, refreshSeconds * 1000, lastFullMs * 4)
}

/**
 * Runs refreshes one at a time. A refresh asked for while one is in flight is dropped, or with `queue` runs once
 * more when the current one ends, so a change made during a slow refresh still shows; a queued full refresh wins
 * over a queued quick one.
 */
export class Serial {
  private running = false
  private again: "quick" | "full" | null = null

  constructor(private readonly refresh: (full: boolean) => Promise<void>) {}

  get busy(): boolean {
    return this.running
  }

  /**
   * Run `first` (if any), then refresh, in full with `full`. Returns false, doing nothing, when a run is already in
   * flight.
   */
  async run(opts: { first?: () => Promise<void>; queue?: boolean; full?: boolean } = {}): Promise<boolean> {
    if (this.running) {
      if (opts.queue && !opts.first) this.again = opts.full || this.again === "full" ? "full" : "quick"
      return false
    }
    this.running = true
    try {
      if (opts.first) await opts.first()
      let full = Boolean(opts.full)
      for (;;) {
        this.again = null
        await this.refresh(full)
        if (!this.again) break
        full = this.again === "full"
      }
    } finally {
      this.running = false
    }
    return true
  }
}
