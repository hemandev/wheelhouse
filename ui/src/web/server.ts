// `wh ui --web`: the dashboard in a browser. One page on 127.0.0.1 that reads /api/state (web/state.ts: the terminal
// UI's own rows and panels), refreshed on the terminal UI's schedule: quick every `ui.refresh_seconds` and when
// records/ change, the git state at start, on request and every `fullEvery`. Read only, apart from rerunning doctor
// (`wh doctor --json`, as `r` on the Doctor pane does). Needs none of the terminal UI's dependencies.

import { watch } from "node:fs"
import type { FSWatcher } from "node:fs"
import { join } from "node:path"
import { Serial, fullEvery, whLoader } from "../data.ts"
import type { Loader } from "../data.ts"
import type { Dashboard } from "../types.ts"
import { page } from "./page.ts"
import { webState } from "./state.ts"

export interface WebOptions {
  loader: Loader
  /** 0 picks a free port. */
  port: number
  refreshSeconds: number
  /** The page's script, built by `buildClient`. */
  client: string
  /** Watched recursively; a change refreshes at once (quick). */
  watchDir?: string
}

export interface WebServer {
  url: string
  port: number
  /** Resolves when the first refresh has landed (or failed). */
  ready: Promise<void>
  stop: () => void
}

/** Where `wh ui --web` listens unless `--port` says otherwise; taken, it picks a free port. */
export const DEFAULT_PORT = 7357

/** Requests that change something must carry this header: a page on another site cannot send it without asking. */
export const WRITE_HEADER = "x-wheelhouse"

/** The page's script, bundled for the browser. */
export async function buildClient(): Promise<string> {
  const out = await Bun.build({ entrypoints: [join(import.meta.dir, "client.ts")], target: "browser" })
  const js = out.outputs[0]
  if (!out.success || !js) throw new Error(`could not build the page's script: ${out.logs.join("\n")}`)
  return js.text()
}

/** Only this machine, by the names it calls itself: a DNS-rebinding page asks with its own host name. */
function hostAllowed(host: string | null, port: number): boolean {
  return host !== null && [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host)
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } })

/** The dashboard without its build time, hashed: a refresh that changed nothing leaves the page as it is. */
function fingerprint(d: Dashboard): number | bigint {
  return Bun.hash(JSON.stringify({ ...d, generatedAt: "" }))
}

export function startWebServer(opts: WebOptions): WebServer {
  let data: Dashboard | null = null
  let updated: Date | null = null
  let error: string | null = null
  let busy = "loading…"
  let version = 0
  let seen: number | bigint | null = null
  let fullAt = 0
  let fullMs = 0
  let stateText: string | null = null

  const bump = () => {
    version++
    stateText = null
  }

  async function load(full: boolean) {
    const started = Date.now()
    try {
      const d = await opts.loader.dashboard({ quick: !full })
      updated = new Date()
      if (full) {
        fullAt = Date.now()
        fullMs = fullAt - started
      }
      const fp = fingerprint(d)
      if (fp !== seen || error) {
        seen = fp
        data = d
        error = null
        bump()
      }
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_)
      bump()
    }
  }
  const serial = new Serial(load)

  async function run(label: string, o: Parameters<Serial["run"]>[0]) {
    busy = label
    try {
      await serial.run(o)
    } finally {
      if (!serial.busy) busy = ""
    }
  }

  const ready = run("loading…", { full: true })
  const timer = setInterval(
    () => {
      if (!serial.busy) serial.run({ full: Date.now() - fullAt >= fullEvery(opts.refreshSeconds, fullMs) })
    },
    Math.max(1, opts.refreshSeconds) * 1000,
  )
  let watcher: FSWatcher | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  if (opts.watchDir) {
    try {
      watcher = watch(opts.watchDir, { recursive: true }, () => {
        clearTimeout(debounce)
        debounce = setTimeout(() => serial.run({ queue: true }), 300)
      })
    } catch {
      // no records folder yet: polling still picks changes up
    }
  }

  const server = Bun.serve({
    port: opts.port,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const url = new URL(req.url)
      if (!hostAllowed(req.headers.get("host"), srv.port ?? 0))
        return new Response("wh ui --web answers on localhost only", { status: 403 })
      if (req.method === "POST") {
        if (req.headers.get(WRITE_HEADER) !== "1") return new Response("missing header", { status: 403 })
        if (url.pathname === "/api/refresh") {
          if (serial.busy) void serial.run({ queue: true, full: true })
          else void run("refreshing…", { full: true })
          return json({ ok: true }, 202)
        }
        if (url.pathname === "/api/doctor") {
          if (serial.busy)
            return json({ ok: false, message: "a refresh is running: try again in a moment" }, 409)
          void run("running doctor…", { first: opts.loader.doctor })
          return json({ ok: true }, 202)
        }
        return new Response("not found", { status: 404 })
      }
      if (req.method !== "GET") return new Response("method not allowed", { status: 405 })
      if (url.pathname === "/")
        return new Response(page(), {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        })
      if (url.pathname === "/app.js")
        return new Response(opts.client, {
          headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
        })
      if (url.pathname === "/api/status")
        return json({ version, updated: updated?.toISOString() ?? null, busy, error })
      if (url.pathname === "/api/state") {
        stateText ??= JSON.stringify(webState(data, { version, updated, busy, error }))
        return new Response(stateText, {
          headers: { "content-type": "application/json", "cache-control": "no-store" },
        })
      }
      return new Response("not found", { status: 404 })
    },
  })
  const port = server.port ?? opts.port
  return {
    url: `http://localhost:${port}/`,
    port,
    ready,
    stop: () => {
      clearInterval(timer)
      clearTimeout(debounce)
      watcher?.close()
      server.stop(true)
    },
  }
}

if (import.meta.main) {
  const root = process.env.WHEELHOUSE_ROOT
  if (!root) {
    console.error("WHEELHOUSE_ROOT is not set: start the web UI with `wh ui --web`")
    process.exit(2)
  }
  const bun = process.env.WHEELHOUSE_BUN || process.execPath
  const asked = process.env.WHEELHOUSE_WEB_PORT
  const base = {
    loader: whLoader(bun, root),
    refreshSeconds: Number(process.env.WHEELHOUSE_REFRESH_SECONDS) || 3,
    client: await buildClient(),
    watchDir: join(root, "records"),
  }
  let web: WebServer
  try {
    web = startWebServer({ ...base, port: asked ? Number(asked) : DEFAULT_PORT })
  } catch (error) {
    // The default port taken (another `wh ui --web`, say): any free one. A port asked for is not swapped.
    if (asked || (error as { code?: string }).code !== "EADDRINUSE") throw error
    web = startWebServer({ ...base, port: 0 })
  }
  console.log(`wheelhouse dashboard at ${web.url} (this machine only; Ctrl+C to stop)`)
  const stop = () => {
    web.stop()
    process.exit(0)
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
}
