// wheelhouse session hooks for OpenCode. Loaded automatically from .opencode/plugins/.
//
// OpenCode runs plugins on Bun, so the kernel runs in-process: no subprocess per tool call. Every decision is
// made in src/lib/hook.ts, which other harnesses reach through `wh hook <event>`.
//
//   first prompt or model call  -> session-start: the brief goes into the system prompt
//   prompt                      -> prompt: likely repo, related records, notes from the last turn
//   permission evaluate         -> pre-tool: deny or ask, with the reason
//   tracked call executed       -> post-tool: changed records and repo files, skills used, approved asks, signals
//   turn finished               -> stop: flush signals, commit records (a detached process, never pushes)
//
// Each hook has a time limit; a hook that fails or runs out of time is skipped: it never stops the work.

import { join, resolve as resolvePath } from "node:path"
import { bunPath, handle } from "../../../src/lib/hook.ts"
import type { Payload, Result } from "../../../src/lib/hook.ts"

const ROOT = resolvePath(import.meta.dir, "..", "..", "..")
const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "patch", "apply_patch"])
const READ_TOOLS = new Set(["read", "view"])
const SKILL_FILE = /[\\/]\.(?:agents|claude)[\\/]skills[\\/][\w-]+[\\/]SKILL\.md$/
const WH_COMMAND = /(?:^|[\s"'/\\])(?:wh|cli\.ts)\b/
const INFO_TTL_MS = 5_000

type Info = { parentID?: string; directory?: string }
type Any = Record<string, any>

function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(fallback), ms)
    }),
  ])
}

const run = (event: string, payload: Payload, ms: number): Promise<Result> =>
  within(handle(event, { harness: "opencode", ...payload }, ROOT), ms, {})

function exitOf(event: Any): number | undefined {
  for (const r of [event.result, event.output]) {
    const v = r?.structured?.exit ?? r?.metadata?.exit ?? r?.exit
    if (Number.isInteger(v)) return v
  }
  return undefined
}

function textOf(out: unknown): string {
  if (out == null) return ""
  if (typeof out === "string") return out
  if (Array.isArray(out)) return out.map(textOf).filter(Boolean).join("\n")
  if (typeof out === "object") {
    const o = out as Any
    const parts = ["output", "stdout", "text", "stderr"]
      .filter((k) => typeof o[k] === "string")
      .map((k) => o[k])
    if (o.content != null) parts.push(textOf(o.content))
    return parts.filter(Boolean).join("\n")
  }
  return ""
}

function tracked(tool: string, input: Any, failed: boolean, asked: boolean): boolean {
  if (failed || asked || WRITE_TOOLS.has(tool) || tool === "skill") return true
  if (READ_TOOLS.has(tool)) return SKILL_FILE.test(String(input?.filePath ?? input?.path ?? ""))
  return typeof input?.command === "string" && WH_COMMAND.test(input.command)
}

function parseInfo(raw: Any): Info {
  const s = raw?.data ?? raw
  const directory = s?.location?.directory ?? s?.directory
  return {
    parentID: s?.parentID ?? s?.parentId ?? s?.parent_id,
    directory: directory ? (s.subpath ? join(directory, s.subpath) : directory) : undefined,
  }
}

/** The end-of-turn save must outlive `opencode run`, which exits as soon as the turn ends. */
function stopDetached(payload: Payload) {
  const bun = bunPath()
  if (!bun) {
    void run("stop", payload, 60_000)
    return
  }
  try {
    const child = Bun.spawn([bun, join(ROOT, "src", "cli.ts"), "hook", "stop", "--harness", "opencode"], {
      cwd: ROOT,
      stdin: new Blob([JSON.stringify(payload)]),
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
      env: { ...process.env, WHEELHOUSE_ROOT: ROOT },
    })
    child.unref()
  } catch {
    void run("stop", payload, 60_000)
  }
}

export default {
  id: "wheelhouse",
  async setup(ctx: Any) {
    const sessions = new Map<string, { brief: Promise<string>; turn: string }>()
    const infos = new Map<string, { at: number; value: Promise<Info> }>()
    const calls = new Map<string, { tool: string; input: Any }>()
    const asked = new Set<string>()

    const sessionInfo = (sessionID: string): Promise<Info> => {
      const hit = infos.get(sessionID)
      if (hit && Date.now() - hit.at < INFO_TTL_MS) return hit.value
      const value = Promise.resolve()
        .then(() => ctx.session.get({ sessionID }))
        .then(parseInfo)
        .catch(() => ({}))
      infos.set(sessionID, { at: Date.now(), value })
      return value
    }

    const base = async (sessionID: string): Promise<Payload> => {
      const info = await sessionInfo(sessionID)
      const payload: Payload = { session_id: sessionID, cwd: info.directory || ROOT }
      if (info.parentID) Object.assign(payload, { child: true, parent_session_id: info.parentID })
      return payload
    }

    const ensure = (sessionID: string) => {
      let s = sessions.get(sessionID)
      if (!s) {
        const brief = base(sessionID).then(async (p) =>
          p.child ? "" : String((await run("session-start", p, 20_000)).context ?? ""),
        )
        s = { brief, turn: "" }
        sessions.set(sessionID, s)
      }
      return s
    }

    await ctx.session.hook("prompt", async (event: Any) => {
      const s = ensure(event.sessionID)
      await s.brief
      const p = await base(event.sessionID)
      if (p.child) return
      const r = await run("prompt", { ...p, prompt: event.prompt?.text || "" }, 10_000)
      s.turn = String(r.context ?? "")
    })

    await ctx.session.hook("context", async (event: Any) => {
      const s = ensure(event.sessionID)
      const brief = await s.brief
      if (brief) event.system.push({ type: "text", text: brief })
      if (s.turn) event.system.push({ type: "text", text: s.turn })
    })

    await ctx.tool.hook("execute.before", (event: Any) => {
      calls.set(event.id, { tool: event.tool, input: event.input })
    })

    await ctx.permission.hook("evaluate", async (event: Any) => {
      if (event.effect === "deny") return
      const known = event.source?.id ? calls.get(event.source.id) : undefined
      const resources: string[] = event.resources || []
      const tool = known ? known.tool : event.action
      const input = known
        ? known.input
        : event.action === "shell" || event.action === "bash"
          ? { command: resources.join(" ") }
          : { path: resources[0] }
      const p = await base(event.sessionID)
      const callID = event.source?.id
      const r = await run("pre-tool", { ...p, tool, input, ...(callID ? { call_id: callID } : {}) }, 5_000)
      if (r.decision === "deny") {
        event.effect = "deny"
        event.message = r.reason
      } else if (r.decision === "ask") {
        event.effect = "ask"
        event.message = r.reason
        if (callID) asked.add(callID)
      }
    })

    await ctx.tool.hook("execute.after", async (event: Any) => {
      calls.delete(event.id)
      const exit = exitOf(event)
      const failed = event.error != null || (exit !== undefined && exit !== 0)
      const wasAsked = asked.delete(event.id)
      if (!tracked(event.tool, event.input, failed, wasAsked)) return
      const p = await base(event.sessionID)
      const extra: Payload = { call_id: event.id }
      if (exit !== undefined) extra.exit = exit
      if (event.error != null) extra.failed = true
      if (failed) extra.output = textOf(event.result ?? event.output ?? event.error).slice(0, 4_000)
      await run("post-tool", { ...p, tool: event.tool, input: event.input, ...extra }, 5_000)
    })

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const ev of ctx.event.subscribe({ signal: controller.signal })) {
          const data = ev.data ?? ev.properties ?? {}
          if (ev.type === "session.updated" && data.info?.id) {
            const info = parseInfo(data.info)
            if (info.directory) infos.set(data.info.id, { at: Date.now(), value: Promise.resolve(info) })
            continue
          }
          if (ev.type !== "session.execution.succeeded" && ev.type !== "session.execution.failed") continue
          if (data.sessionID) void base(data.sessionID).then((p) => (p.child ? undefined : stopDetached(p)))
        }
      } catch {
        // the stream ends when the plugin unloads
      }
    })()
    return () => controller.abort()
  },
}
