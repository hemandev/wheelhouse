// `report shot`: full-page PNGs of a report (or any HTML file) at desktop and phone width, for review. A report
// folder is built first, so the shots show its current sources. Also handy for looking at site pages.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Browser, findChrome } from "../chrome.ts"
import { buildReport, cacheRoot, ReportError } from "./build.tsx"

export interface ShotOptions {
  out?: string
  width?: number
  dark?: boolean
}

export interface Shot {
  path: string
  width: number
  theme: "light" | "dark"
}

export async function shoot(
  target: string,
  opts: ShotOptions = {},
): Promise<{ shots: Shot[]; built: boolean }> {
  const abs = resolve(target)
  if (!existsSync(abs)) throw new ReportError(`${target}: not found`)
  let file = abs
  let built = false
  let name = basename(abs).replace(/\.html?$/, "")
  if (name === "index") name = `${basename(dirname(abs))}-index`
  if (statSync(abs).isDirectory()) {
    file = join(abs, "report.html")
    name = basename(abs).replace(/^\d{4}-\d{2}-\d{2}-/, "")
    await buildReport(abs)
    built = true
  }
  const chrome = findChrome()
  if (!chrome)
    throw new ReportError("Chrome was not found: install Google Chrome or Chromium, or set CHROME_PATH")
  const out = resolve(opts.out ?? join(cacheRoot(abs), "report-shots", name))
  mkdirSync(out, { recursive: true })
  const width = opts.width ?? 1280
  const plan: { width: number; mobile: boolean; theme: "light" | "dark" }[] = [
    { width, mobile: false, theme: "light" },
    { width: 390, mobile: true, theme: "light" },
  ]
  if (opts.dark)
    plan.push({ width, mobile: false, theme: "dark" }, { width: 390, mobile: true, theme: "dark" })
  const browser = await Browser.launch(chrome)
  const shots: Shot[] = []
  try {
    const page = await browser.newPage()
    for (const p of plan) {
      await page.viewport(p.width, p.mobile ? 844 : 900, { mobile: p.mobile, dark: p.theme === "dark" })
      await page.goto(pathToFileURL(file).href)
      await page.evaluate("document.fonts ? document.fonts.ready.then(() => true) : true")
      const png = await page.screenshot()
      const path = join(out, `${name}-${p.width}${p.theme === "dark" ? "-dark" : ""}.png`)
      writeFileSync(path, png)
      shots.push({ path, width: p.width, theme: p.theme })
    }
  } finally {
    await browser.close()
  }
  return { shots, built }
}
