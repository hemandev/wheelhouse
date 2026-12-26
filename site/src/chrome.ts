// Headless Chrome over the DevTools protocol: render Mermaid diagrams at build time and take screenshots for review.
// CHROME_PATH overrides the lookup; CHROME_PATH=none (or off) makes every caller take its no-Chrome path.

import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const MAC_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]
const PATH_NAMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "chrome",
  "msedge",
]
const WINDOWS_PATHS = [
  String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
  String.raw`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
  String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
]

export function findChrome(): string | null {
  const env = process.env.CHROME_PATH
  if (env != null && env !== "") {
    if (["none", "off", "false", "0"].includes(env.toLowerCase())) return null
    return existsSync(env) ? env : null
  }
  if (process.platform === "darwin") for (const p of MAC_PATHS) if (existsSync(p)) return p
  if (process.platform === "win32") for (const p of WINDOWS_PATHS) if (existsSync(p)) return p
  for (const name of PATH_NAMES) {
    const found = Bun.which(name)
    if (found) return found
  }
  return null
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }
type Listener = (params: Record<string, unknown>, sessionId?: string) => void

export class Browser {
  private ws: WebSocket
  private nextId = 1
  private pending = new Map<number, Pending>()
  private listeners = new Map<string, Set<Listener>>()

  private constructor(
    private proc: Bun.Subprocess,
    ws: WebSocket,
    private profile: string,
  ) {
    this.ws = ws
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number
        method?: string
        params?: Record<string, unknown>
        sessionId?: string
        result?: unknown
        error?: { message: string }
      }
      if (msg.id != null) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      } else if (msg.method) {
        for (const l of this.listeners.get(msg.method) ?? []) l(msg.params ?? {}, msg.sessionId)
      }
    })
  }

  static async launch(chrome: string, timeoutMs = 20_000): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), "wh-chrome-"))
    const proc = Bun.spawn(
      [
        chrome,
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--hide-scrollbars",
        "--allow-file-access-from-files",
        "about:blank",
      ],
      { stdout: "ignore", stderr: "pipe" },
    )
    const url = await readDevtoolsUrl(proc, timeoutMs)
    const ws = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true })
      ws.addEventListener("error", () => reject(new Error("could not connect to Chrome")), { once: true })
    })
    return new Browser(proc, ws, profile)
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const id = this.nextId++
    const msg: Record<string, unknown> = { id, method, params }
    if (sessionId) msg.sessionId = sessionId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject })
      this.ws.send(JSON.stringify(msg))
    })
  }

  on(method: string, listener: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(method, set)
    return () => set.delete(listener)
  }

  async newPage(): Promise<Page> {
    const { targetId } = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })
    const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    })
    const page = new Page(this, sessionId)
    await page.send("Page.enable")
    await page.send("Runtime.enable")
    return page
  }

  async close() {
    try {
      await this.send("Browser.close")
    } catch {
      // Already gone.
    }
    this.ws.close()
    this.proc.kill()
    await this.proc.exited
    rmSync(this.profile, { recursive: true, force: true })
  }
}

export class Page {
  constructor(
    private browser: Browser,
    private sessionId: string,
  ) {}

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.browser.send<T>(method, params, this.sessionId)
  }

  async viewport(width: number, height: number, opts: { mobile?: boolean; dark?: boolean } = {}) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: opts.mobile ? 2 : 1,
      mobile: Boolean(opts.mobile),
    })
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: opts.dark ? "dark" : "light" }],
    })
  }

  async goto(url: string, timeoutMs = 30_000) {
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error(`timed out loading ${url}`))
      }, timeoutMs)
      const off = this.browser.on("Page.loadEventFired", (_p, sid) => {
        if (sid !== this.sessionId) return
        clearTimeout(timer)
        off()
        resolve()
      })
    })
    await this.send("Page.navigate", { url })
    await loaded
  }

  async evaluate<T>(expression: string): Promise<T> {
    const r = await this.send<{
      result: { value?: unknown }
      exceptionDetails?: { text: string; exception?: { description?: string } }
    }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value as T
  }

  // Full-page PNG at the current viewport width.
  async screenshot(): Promise<Uint8Array> {
    const metrics = await this.send<{ cssContentSize: { width: number; height: number } }>(
      "Page.getLayoutMetrics",
    )
    const { width, height } = metrics.cssContentSize
    const r = await this.send<{ data: string }>("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(width), height: Math.min(Math.ceil(height), 16_000), scale: 1 },
    })
    return Uint8Array.from(Buffer.from(r.data, "base64"))
  }
}

async function readDevtoolsUrl(proc: Bun.Subprocess<"ignore", "ignore", "pipe">, timeoutMs: number) {
  const reader = proc.stderr.getReader()
  const decoder = new TextDecoder()
  let text = ""
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<{ done: true; value: undefined }>((resolve) => {
      timer = setTimeout(() => resolve({ done: true, value: undefined }), Math.max(0, deadline - Date.now()))
    })
    const { done, value } = await Promise.race([reader.read(), timeout])
    clearTimeout(timer)
    if (value) text += decoder.decode(value)
    const m = text.match(/DevTools listening on (ws:\/\/\S+)/)
    if (m?.[1]) {
      // Keep draining stderr so Chrome never blocks on a full pipe.
      void (async () => {
        try {
          while (!(await reader.read()).done) {
            // discard
          }
        } catch {
          // Chrome exited.
        }
      })()
      return m[1]
    }
    if (done) break
  }
  proc.kill()
  throw new Error(`Chrome did not start: ${text.trim().split("\n").slice(-3).join(" ")}`)
}
