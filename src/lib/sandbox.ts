// Sandbox mode: the ops repo runs in a throwaway container per conversation (a chat bot's session image), set by
// the image with WHEELHOUSE_SANDBOX=1, never by a person or the agent (the guard denies setting it in a command).
//
//   records     new ones start shared (the container is deleted when it goes idle); published after every turn
//   signals     stay in .cache/ (never committed to the shared records branch)
//   start       no per-machine work: no wh sync, wh ops pull, one-time steps or git hook setup
//   guard       nobody at the keyboard: an ask is a deny, except rules the ops repo lists under `sandbox_pass:`
//               in policy/local.yaml (the sandbox's host confirms those itself)
//
// Two variables go with it, and are read whenever set:
//   WHEELHOUSE_AUTHOR        the handle records are written under (instead of me.handle or git user.name)
//   WHEELHOUSE_RECORD_META   a JSON object of extra front matter for new records, e.g. {"chat_thread": "https://…"}

import type { YamlMap } from "./yaml.ts"

export const ENV = "WHEELHOUSE_SANDBOX"

export function on(): boolean {
  return process.env[ENV] === "1"
}

/** The handle records are written under when the environment names one. */
export function author(): string | null {
  return process.env.WHEELHOUSE_AUTHOR?.trim() || null
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/
/** Front matter a new record keeps for itself: the environment cannot set or override these. */
const RESERVED = new Set([
  "title",
  "status",
  "date",
  "author",
  "authors",
  "summary",
  "share",
  "ticket",
  "jira",
  "links",
  "outcome",
  "worktrees",
  "investigations",
])

/**
 * Extra front matter for new records from WHEELHOUSE_RECORD_META: string values under plain lowercase keys, at most
 * 500 characters each and one line. Anything else is dropped (a bad value never stops a record being made).
 */
export function recordMeta(): YamlMap {
  const raw = process.env.WHEELHOUSE_RECORD_META?.trim()
  if (!raw) return {}
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {}
  const out: YamlMap = {}
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (!KEY.test(k) || RESERVED.has(k) || typeof v !== "string") continue
    const value = v.trim()
    if (value && value.length <= 500 && !/[\r\n]/.test(value)) out[k] = value
  }
  return out
}
