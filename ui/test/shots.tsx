// Renders every pane with demo data into HTML files (colours included), for looking at the UI without a terminal.
// `bun test/shots.tsx <out dir> [cols] [rows]`, then open the files or screenshot them with a headless browser.

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { CapturedFrame, RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { App } from "../src/app.tsx"
import type { Runner } from "../src/app.tsx"
import { demo } from "./fixture.ts"

const out = process.argv[2] ?? "shots"
const cols = Number(process.argv[3] ?? 120)
const rows = Number(process.argv[4] ?? 34)
mkdirSync(out, { recursive: true })

const hex = (c: RGBA) =>
  `#${c
    .toInts()
    .slice(0, 3)
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

function html(frame: CapturedFrame, title: string): string {
  const lines = frame.lines.map((l) =>
    l.spans
      .map((s) => {
        const bold = s.attributes % 2 === 1 ? "font-weight:700;" : ""
        const bg = s.bg.a > 0 ? `background:${hex(s.bg)};` : ""
        return `<span style="color:${hex(s.fg)};${bg}${bold}">${esc(s.text)}</span>`
      })
      .join(""),
  )
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>
body{margin:0;background:#11131a}pre{margin:0;padding:12px;font:15px/1.25 "JetBrains Mono","SF Mono",Menlo,monospace;
background:#11131a;display:inline-block}span{white-space:pre}</style><pre>${lines.join("\n")}</pre>`
}

const runner: Runner = {
  interactive: () => Promise.resolve(null),
  detached: () => null,
  copy: () => null,
  pick: () => null,
  quit: () => null,
}
const setup = await testRender(
  () => (
    <App
      loader={{ dashboard: () => Promise.resolve(demo()), doctor: () => Promise.resolve() }}
      runner={runner}
      refreshSeconds={3600}
      ctx={{ platform: "darwin", env: {}, has: () => true, root: "/home/me/ops", pick: false }}
    />
  ),
  { width: cols, height: rows },
)
await setup.waitForFrame((f) => f.includes("updated"))

const shots: [string, string[]][] = [
  ["1-home", ["1"]],
  ["2-repos", ["2", "j"]],
  ["2-repos-all", ["a"]],
  ["3-records", ["3"]],
  ["4-signals", ["4"]],
  ["5-skills", ["5"]],
  ["6-doctor", ["6"]],
  ["7-help", ["?"]],
]
for (const [name, keys] of shots) {
  for (const k of keys) setup.mockInput.pressKey(k)
  await setup.waitForVisualIdle()
  await setup.renderOnce()
  writeFileSync(join(out, `${name}.html`), html(setup.captureSpans(), name))
  if (name === "7-help") setup.mockInput.pressKey("x")
}
setup.renderer.destroy()
console.log(`wrote ${shots.length} files to ${out}`)
process.exit(0)
