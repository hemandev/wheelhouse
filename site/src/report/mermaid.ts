// Mermaid source to SVG at build time, in headless Chrome with the mermaid bundle from node_modules: one Chrome for
// all diagrams of a build, a light and a dark rendering of each, cached by source hash so rebuilds are instant.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Browser, findChrome } from "../chrome.ts"
import { siteDir } from "./bundle.ts"
import { hashText } from "./state.ts"
import type { DiagramResult } from "./state.ts"

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'

const THEMES = {
  light: {
    darkMode: false,
    background: "#ffffff",
    fontFamily: FONT,
    fontSize: "15px",
    primaryColor: "#eef1fb",
    primaryBorderColor: "#8a9ad8",
    primaryTextColor: "#1f2335",
    secondaryColor: "#f3f4f8",
    secondaryBorderColor: "#c9cde0",
    tertiaryColor: "#f7f8fb",
    tertiaryBorderColor: "#d5d8e6",
    lineColor: "#5c6285",
    textColor: "#1f2335",
    noteBkgColor: "#fbf3e4",
    noteBorderColor: "#d8b679",
    noteTextColor: "#3d3220",
    clusterBkg: "#f7f8fb",
    clusterBorder: "#c9cde0",
    edgeLabelBackground: "#ffffff",
    actorBkg: "#eef1fb",
    actorBorder: "#8a9ad8",
    signalColor: "#5c6285",
    signalTextColor: "#1f2335",
  },
  dark: {
    darkMode: true,
    background: "#16161e",
    fontFamily: FONT,
    fontSize: "15px",
    primaryColor: "#24283b",
    primaryBorderColor: "#7aa2f7",
    primaryTextColor: "#c0caf5",
    secondaryColor: "#1f2335",
    secondaryBorderColor: "#3b4261",
    tertiaryColor: "#1a1b26",
    tertiaryBorderColor: "#3b4261",
    lineColor: "#7c83ad",
    textColor: "#c0caf5",
    noteBkgColor: "#2b2a24",
    noteBorderColor: "#e0af68",
    noteTextColor: "#e8dcc2",
    clusterBkg: "#1a1b26",
    clusterBorder: "#3b4261",
    edgeLabelBackground: "#16161e",
    actorBkg: "#24283b",
    actorBorder: "#7aa2f7",
    signalColor: "#7c83ad",
    signalTextColor: "#c0caf5",
  },
}

const CONFIG = (theme: keyof typeof THEMES) => ({
  startOnLoad: false,
  theme: "base",
  themeVariables: THEMES[theme],
  securityLevel: "strict",
  flowchart: { htmlLabels: false, curve: "basis", padding: 14 },
  sequence: { useMaxWidth: true },
  fontFamily: FONT,
})

function mermaidVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(siteDir, "node_modules", "mermaid", "package.json"), "utf-8"))
    return String(pkg.version)
  } catch {
    return "?"
  }
}

const CONFIG_HASH = hashText(JSON.stringify([CONFIG("light"), CONFIG("dark"), mermaidVersion()]))

export async function renderDiagrams(
  needed: Map<string, string>,
  cacheDir: string,
): Promise<Map<string, DiagramResult>> {
  const out = new Map<string, DiagramResult>()
  const todo = new Map<string, string>()
  mkdirSync(cacheDir, { recursive: true })
  for (const [key, code] of needed) {
    const file = join(cacheDir, `${key}-${CONFIG_HASH}.json`)
    if (existsSync(file)) {
      try {
        out.set(key, JSON.parse(readFileSync(file, "utf-8")) as DiagramResult)
        continue
      } catch {
        // Re-render a broken cache entry.
      }
    }
    todo.set(key, code)
  }
  if (!todo.size) return out
  const chrome = findChrome()
  if (!chrome) return out
  const tmp = mkdtempSync(join(tmpdir(), "wh-mermaid-"))
  const browser = await Browser.launch(chrome)
  try {
    const page = await browser.newPage()
    const bundle = pathToFileURL(Bun.resolveSync("mermaid/dist/mermaid.min.js", siteDir)).href
    const html = join(tmp, "render.html")
    writeFileSync(html, `<!doctype html><meta charset="utf-8"><body><script src="${bundle}"></script></body>`)
    await page.goto(pathToFileURL(html).href)
    const jobs = [...todo].map(([key, code]) => ({ key, code }))
    const script = `(async () => {
      const jobs = ${JSON.stringify(jobs)};
      const configs = ${JSON.stringify({ light: CONFIG("light"), dark: CONFIG("dark") })};
      const out = {};
      for (const job of jobs) {
        const r = {};
        for (const theme of ["light", "dark"]) {
          try {
            mermaid.initialize(configs[theme]);
            const { svg } = await mermaid.render("m" + job.key + theme[0], job.code);
            r[theme] = svg;
          } catch (e) {
            r.error = String(e && e.message || e).split("\\n").slice(0, 3).join(" ");
            break;
          }
        }
        out[job.key] = r;
      }
      return out;
    })()`
    const results = await page.evaluate<Record<string, DiagramResult>>(script)
    for (const [key, r] of Object.entries(results)) {
      out.set(key, r)
      if (r.light && r.dark) writeFileSync(join(cacheDir, `${key}-${CONFIG_HASH}.json`), JSON.stringify(r))
    }
  } finally {
    await browser.close()
    rmSync(tmp, { recursive: true, force: true })
  }
  return out
}
