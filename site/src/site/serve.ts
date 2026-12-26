// `serve`: build into .cache/site-preview, serve it on localhost, rebuild when records/ or the config change, and
// reload open pages after each rebuild. Each rebuild runs in a fresh process, so edited report components load anew.

import { existsSync, renameSync, rmSync, statSync, watch } from "node:fs"
import type { FSWatcher } from "node:fs"
import { extname, join, normalize, resolve } from "node:path"

const CLI = join(import.meta.dir, "..", "cli.ts")

const RELOAD = `<script>(()=>{let v=null;const tick=async()=>{try{const r=await fetch("/__wh/version");const t=await r.text();if(v!==null&&t!==v)location.reload();v=t}catch{}setTimeout(tick,800)};tick()})()</script>`

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".csv": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
}

export interface ServeOptions {
  root: string
  port: number
  private: boolean
}

export async function serveSite(opts: ServeOptions): Promise<void> {
  const root = resolve(opts.root)
  const out = join(root, ".cache", "site-preview")
  let version = 0
  let building = false
  let again = false

  // When the latest build started: a change older than that is already in the site.
  let builtFrom = 0
  const build = async () => {
    if (building) {
      again = true
      return
    }
    building = true
    const started = Date.now()
    builtFrom = started
    // Build beside the served folder and swap it in when done, so a page asked for mid-build is the previous
    // build's, not a missing file.
    const next = `${out}.next`
    const args = ["bun", CLI, "build", "--root", root, "--out", next, ...(opts.private ? ["--private"] : [])]
    const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
    const code = await p.exited
    if (existsSync(next)) {
      rmSync(out, { recursive: true, force: true })
      renameSync(next, out)
    }
    const time = new Date().toLocaleTimeString()
    if (stderr.trim()) console.error(stderr.trim())
    console.log(`[${time}] ${code === 0 ? stdout.trim() : "build failed"} (${Date.now() - started} ms)`)
    version++
    building = false
    if (again) {
      again = false
      await build()
    }
  }

  await build()

  const rebuild = async () => {
    try {
      await build()
    } catch (error) {
      console.error(error)
    }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(rebuild, 200)
  }
  const watchers: FSWatcher[] = []
  const records = join(root, "records")
  if (existsSync(records))
    watchers.push(
      watch(records, { recursive: true }, (_e, name) => {
        const n = String(name ?? "")
        if (n.includes("report.html") || n.includes(".cache") || n.startsWith(".git")) return
        // The build reads and copies every evidence file, and some file systems (APFS) report a copy as an event
        // on its source: without this the server rebuilt every few seconds, forever. A real change gives the file
        // a new mtime or ctime; a file that is gone is a change too.
        try {
          const st = statSync(join(records, n))
          if (Math.max(st.mtimeMs, st.ctimeMs) < builtFrom) return
        } catch {
          // gone, or unreadable: rebuild
        }
        schedule()
      }),
    )
  for (const f of ["config.yaml", "config.local.yaml"])
    if (existsSync(join(root, f))) watchers.push(watch(join(root, f), schedule))

  const server = Bun.serve({
    port: opts.port,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/__wh/version") return new Response(String(version))
      let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "")
      if (path.includes("..")) return new Response("not found", { status: 404 })
      let file = join(out, path)
      if (existsSync(file) && statSync(file).isDirectory()) {
        path = join(path, "index.html")
        file = join(out, path)
      }
      let status = 200
      if (!existsSync(file)) {
        file = join(out, "404.html")
        status = 404
        if (!existsSync(file)) return new Response("not found (the site is still building)", { status })
      }
      const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream"
      if (type.startsWith("text/html")) {
        const html = (await Bun.file(file).text()).replace("</body>", `${RELOAD}</body>`)
        return new Response(html, { status, headers: { "content-type": type, "cache-control": "no-store" } })
      }
      return new Response(Bun.file(file), {
        status,
        headers: { "content-type": type, "cache-control": "no-store" },
      })
    },
  })
  console.log(
    `serving ${opts.private ? "every record (private preview)" : "shared records"} at http://localhost:${server.port}/`,
  )
  console.log("rebuilding when records/ or config.yaml change; Ctrl+C to stop")
  await new Promise<void>((_resolve) => {
    const stop = () => {
      for (const w of watchers) w.close()
      server.stop(true)
      _resolve()
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  })
}
