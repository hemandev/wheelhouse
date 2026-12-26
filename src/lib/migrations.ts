// One-time steps per checkout: `migrations:` in config.yaml, run once on each machine.
//
// An ops repo that changes its layout (moves a folder, renames config keys, converts scheduled jobs) needs every
// checkout to catch up, and checkouts update by a `git pull` at a moment nobody chose. A migration is the ops
// repo's own script; the kernel runs it, in config order, until it exits 0, and remembers that per checkout.
//
//   state     .cache/migrations.json: {<id>: {ok: true, done_at}} or {ok: false, failed_at | stopped_at, tries,
//             output}; `failed_at` is a non-zero exit (retried on the next run, later steps wait), `stopped_at` a
//             step killed at a caller's time budget (still pending, not failed)
//   lock      .cache/migrations.lock, non-blocking: a second runner returns `busy` at once, never waits
//   hooks     run pending steps before each event with a budget (hook.ts); `wh migrate` runs them with none
//
// Steps must be safe to run again: a hook may kill one at its budget and run it from the start later.

import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Migration, Ops } from "./config.ts"
import * as paths from "./paths.ts"
import { optionsFor, redactText } from "./scan.ts"
import { alive } from "./sharing.ts"
import * as signals from "./signals.ts"
import { runCommand } from "./skills.ts"

/** A step is not started with less than this left of the budget: it would only be killed. */
export const MIN_START_MS = 1000
/** Lines of a failed step's output kept in the state file. */
const KEEP_LINES = 20
/** Lines of a successful step's stdout returned as its summary. */
const SUMMARY_LINES = 8

export interface StepState {
  ok: boolean
  done_at?: string
  failed_at?: string
  /** Killed at a caller's time budget: still pending, not failed. */
  stopped_at?: string
  tries?: number
  /** A failure's first lines (stderr first), redacted. */
  output?: string[]
}

export type State = Record<string, StepState>

export interface StepResult {
  id: string
  why: string
  ok: boolean
  exit: number
  /** Success: the last stdout lines (up to 8). Failure: the first lines, stderr first (up to 20). Redacted. */
  output: string[]
  /** Killed at a time limit: its own `timeout`, or the budget (then `stopped`). */
  timedOut: boolean
  /** Killed at the caller's budget: stays pending, runs again later. */
  stopped: boolean
}

export interface RunResult {
  /** Another process holds the lock: nothing ran. */
  busy: boolean
  steps: StepResult[]
  /** Ids still pending afterwards, in config order. */
  pending: string[]
}

export const stateFile = (root: string) => join(paths.cacheDir(root), "migrations.json")
const lockFile = (root: string) => join(paths.cacheDir(root), "migrations.lock")

export function readState(root: string): State {
  try {
    const data = JSON.parse(readFileSync(stateFile(root), "utf-8"))
    return data && typeof data === "object" && !Array.isArray(data) ? (data as State) : {}
  } catch {
    return {}
  }
}

function writeState(root: string, state: State) {
  writeFileSync(stateFile(root), `${JSON.stringify(state, null, 1)}\n`)
}

/** The steps not recorded done, in config order. Throws ConfigError on a malformed list. */
export function pending(root: string, cfg: Ops): Migration[] {
  const state = readState(root)
  return cfg.migrations().filter((m) => state[m.id]?.ok !== true)
}

/** Every step with what is recorded for it (`null`: never run here). */
export function list(root: string, cfg: Ops): { step: Migration; state: StepState | null }[] {
  const state = readState(root)
  return cfg.migrations().map((step) => ({ step, state: state[step.id] ?? null }))
}

/** Take the lock without waiting. A lock whose owner is gone is broken; a live owner means busy. */
function takeLock(file: string): number | null {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(file, "wx")
      writeFileSync(fd, String(process.pid))
      return fd
    } catch {
      try {
        const owner = Number(readFileSync(file, "utf-8").trim())
        const age = Date.now() - statSync(file).mtimeMs
        // A lock just created may not hold its pid yet.
        if (alive(owner) || (!owner && age < 2000)) return null
        unlinkSync(file)
      } catch {
        // gone already: try again
      }
    }
  }
  return null
}

function releaseLock(file: string, fd: number) {
  closeSync(fd)
  try {
    unlinkSync(file)
  } catch {
    // already removed
  }
}

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())

/**
 * Run the pending steps in order, under the lock. Each gets its own `timeout`, capped by what is left of
 * `budgetMs` (none: no cap); a step not reached in the budget stays pending, and so does one killed at the
 * budget. Exit 0 marks a step done; anything else records the failure and stops. `retry: false` stops at the
 * first step tried before (failed or stopped) instead of running it again.
 */
export async function run(
  root: string,
  cfg: Ops,
  opts: { budgetMs?: number; retry?: boolean } = {},
): Promise<RunResult> {
  const steps = cfg.migrations()
  const lock = lockFile(root)
  const fd = takeLock(lock)
  if (fd === null) return { busy: true, steps: [], pending: pending(root, cfg).map((m) => m.id) }
  const results: StepResult[] = []
  try {
    const budget = opts.budgetMs ?? Number.POSITIVE_INFINITY
    const started = Date.now()
    const scan = optionsFor(cfg)
    const clean = (text: string) => redactText(text, scan).text
    for (const m of steps) {
      const state = readState(root)
      const before = state[m.id]
      if (before?.ok) continue
      if (opts.retry === false && before) break
      const left = budget - (Date.now() - started)
      if (left < MIN_START_MS) break
      const own = m.timeout * 1000
      const limit = Math.min(own, left)
      const r = await runCommand(m.run, root, limit, {
        env: { WHEELHOUSE_ROOT: root, WHEELHOUSE_MIGRATION: m.id },
        group: true,
      }).catch((error: unknown) => ({
        code: 127,
        out: "",
        err: `could not start: ${(error as Error).message}`,
        timedOut: false,
      }))
      const tries = (before?.tries ?? 0) + 1
      const now = new Date().toISOString()
      if (r.code === 0 && !r.timedOut) {
        state[m.id] = { ok: true, done_at: now, tries }
        writeState(root, state)
        results.push({
          id: m.id,
          why: m.why,
          ok: true,
          exit: 0,
          output: lines(clean(r.out)).slice(-SUMMARY_LINES),
          timedOut: false,
          stopped: false,
        })
        continue
      }
      const stopped = r.timedOut && limit < own
      const output = [
        ...(r.timedOut && !stopped ? [`timed out after ${m.timeout} s`] : []),
        ...lines(clean(r.err)),
        ...lines(clean(r.out)),
      ].slice(0, KEEP_LINES)
      state[m.id] = stopped
        ? { ok: false, stopped_at: now, tries, output }
        : { ok: false, failed_at: now, tries, output }
      writeState(root, state)
      results.push({ id: m.id, why: m.why, ok: false, exit: r.code, output, timedOut: r.timedOut, stopped })
      if (!stopped)
        signals.emitQuiet(root, {
          source: "probe",
          category: "failure",
          target: `script:migration ${m.id}`,
          basis: "counted-event",
          evidence: `the one-time step ${m.id} ${r.timedOut ? "timed out" : `exited ${r.code}`}`,
          detail: `migration ${m.id} ${r.timedOut ? "timeout" : `exit ${r.code}`}`,
        })
      break
    }
  } finally {
    releaseLock(lock, fd)
  }
  return { busy: false, steps: results, pending: pending(root, cfg).map((m) => m.id) }
}
