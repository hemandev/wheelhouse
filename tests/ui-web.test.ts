import { afterEach, expect, test } from "bun:test"
import { fixture } from "../ui/test/fixture.ts"
import type { Loader } from "../ui/src/data.ts"
import { WRITE_HEADER, buildClient, startWebServer } from "../ui/src/web/server.ts"
import type { WebServer } from "../ui/src/web/server.ts"
import { webState } from "../ui/src/web/state.ts"
import type { WebState } from "../ui/src/web/state.ts"

let web: WebServer | null = null
afterEach(() => {
  web?.stop()
  web = null
})

const meta = { version: 1, updated: null, busy: "", error: null }

test("the web state carries every row with the flags the page's toggles need", () => {
  const d = fixture()
  const s = webState(d, meta)
  expect(s.tabs.map((t) => t.pane)).toEqual(["home", "repos", "records", "signals", "skills", "doctor"])
  for (const p of ["repos", "records", "signals", "skills", "doctor"] as const)
    expect(s.panes[p].length).toBeGreaterThan(0)
  const dirty = d.checkouts.filter((c) => c.changes > 0).map((c) => c.id)
  expect(
    s.panes.repos
      .filter((i) => i.changed)
      .map((i) => i.id)
      .toSorted(),
  ).toEqual(dirty.toSorted())
  // Doctor: ok checks are in the list, flagged, for the "ok checks too" toggle.
  const ok = (d.doctor?.checks ?? []).filter((c) => c.state === "ok").length
  expect(s.panes.doctor.filter((i) => i.ok).length).toBe(ok)
  const rec = s.panes.records[0]
  expect(rec?.prompt).toBe(`continue ${rec?.slug}`)
  expect(s.home?.tiles).toHaveLength(5)
  expect(s.home?.panels.map((p) => p.id)).toEqual(["short", "attention", "work", "notes"])
  expect(webState(null, meta)).toMatchObject({ home: null, ops: null, panes: { repos: [] } })
})

function serve(loader: Partial<Loader> = {}) {
  const calls: string[] = []
  const full: Loader = {
    dashboard: (o) => {
      calls.push(o?.quick ? "quick" : "full")
      return Promise.resolve(fixture())
    },
    doctor: () => {
      calls.push("doctor")
      return Promise.resolve()
    },
    ...loader,
  }
  web = startWebServer({ loader: full, port: 0, refreshSeconds: 3600, client: "/* page script */" })
  return { calls, web }
}

const get = (w: WebServer, path: string, host = `localhost:${w.port}`) =>
  fetch(`http://127.0.0.1:${w.port}${path}`, { headers: { host } })

test("the web server serves the page, its script and the state, and reads git state first", async () => {
  const { calls, web: w } = serve()
  await w.ready
  expect(calls).toEqual(["full"])
  const pageRes = await get(w, "/")
  expect(pageRes.headers.get("content-type")).toContain("text/html")
  expect(await pageRes.text()).toContain('src="/app.js"')
  expect(await (await get(w, "/app.js")).text()).toBe("/* page script */")
  const status = (await (await get(w, "/api/status")).json()) as { version: number; error: string | null }
  expect(status.version).toBe(1)
  expect(status.error).toBeNull()
  const state = (await (await get(w, "/api/state")).json()) as WebState
  expect(state.version).toBe(1)
  expect(state.ops?.name).toBe(fixture().ops.name)
  expect((await get(w, "/nope")).status).toBe(404)
})

test("the web server answers only to this machine's names, and writes only with its header", async () => {
  const { calls, web: w } = serve()
  await w.ready
  expect((await get(w, "/api/state", `evil.example:${w.port}`)).status).toBe(403)
  expect((await get(w, "/api/state", `127.0.0.1:${w.port}`)).status).toBe(200)
  const post = (path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${w.port}${path}`, { method: "POST", headers })
  expect((await post("/api/refresh")).status).toBe(403)
  expect((await post("/api/refresh", { [WRITE_HEADER]: "1" })).status).toBe(202)
  await Bun.sleep(20)
  expect(calls).toEqual(["full", "full"])
  expect((await post("/api/doctor", { [WRITE_HEADER]: "1" })).status).toBe(202)
  await Bun.sleep(20)
  expect(calls).toEqual(["full", "full", "doctor", "quick"])
})

test("a refresh that changed nothing keeps the version, so the page is not redrawn", async () => {
  const { web: w } = serve()
  await w.ready
  const post = () =>
    fetch(`http://127.0.0.1:${w.port}/api/refresh`, { method: "POST", headers: { [WRITE_HEADER]: "1" } })
  await post()
  await Bun.sleep(20)
  const status = (await (await get(w, "/api/status")).json()) as { version: number }
  expect(status.version).toBe(1)
})

test("a failed build shows as an error and the last good state stays", async () => {
  let fail = false
  const { web: w } = serve({
    dashboard: () => (fail ? Promise.reject(new Error("wh dashboard: boom")) : Promise.resolve(fixture())),
  })
  await w.ready
  fail = true
  await fetch(`http://127.0.0.1:${w.port}/api/refresh`, { method: "POST", headers: { [WRITE_HEADER]: "1" } })
  await Bun.sleep(20)
  const state = (await (await get(w, "/api/state")).json()) as WebState
  expect(state.error).toBe("wh dashboard: boom")
  expect(state.panes.records.length).toBeGreaterThan(0)
})

test("the page's script builds for the browser", async () => {
  const js = await buildClient()
  expect(js).toContain("/api/status")
  expect(js).not.toContain("node:")
})
