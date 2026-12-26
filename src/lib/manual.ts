// MANUAL.md: the operating manual. What this setup is, how it runs, who and what is involved, and how to work
// with the person or team. Front matter lists the tools in use by capability; "In short" goes into every brief.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isMap, splitFrontMatter } from "./yaml.ts"

export const CAPABILITIES = ["chat", "tracker", "docs", "code-host", "telemetry", "alerts", "notes"] as const

export interface Manual {
  path: string
  exists: boolean
  tools: Record<string, string>
  inShort: string
  placeholder: boolean
}

export interface Service {
  /** The name a prompt uses ("gearbox is failing"). */
  name: string
  /** What it is, one line. */
  about: string
  /** The repo in repos.yaml that owns it. */
  repo: string
}

/** The manual's Service map: which repo answers for a service, so a prompt naming a service finds its repo. */
export function serviceMap(root: string): Service[] {
  let text = ""
  try {
    text = readFileSync(join(root, "MANUAL.md"), "utf-8")
  } catch {
    return []
  }
  let body = text
  try {
    ;({ body } = splitFrontMatter(text))
  } catch {
    // front matter is optional
  }
  const rows = section(body, "Service map")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|"))
    .map((l) => l.split("|").map((c) => c.trim()))
  return (
    rows
      .map((c, i) => [c, rows[i + 1]] as const)
      // a header row: the next row is the `| --- | --- |` separator
      .filter(
        ([, next]) =>
          !(next && next.length === 5 && (next.slice(1, 4) as string[]).every((x) => /^[-: ]*$/.test(x))),
      )
      .map(([c]) => c)
      .filter((c) => c.length === 5 && c[1] && !/^[-: ]+$/.test(c[1] as string) && !c[1].startsWith("("))
      .map((c) => ({ name: c[1] as string, about: c[2] ?? "", repo: c[3] ?? "" }))
  )
}

export function section(text: string, heading: string): string {
  const re = new RegExp(
    `^##\\s+${heading.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`,
    "m",
  )
  return re.exec(text)?.[1]?.trim() ?? ""
}

export function read(root: string): Manual {
  const path = join(root, "MANUAL.md")
  if (!existsSync(path)) return { path, exists: false, tools: {}, inShort: "", placeholder: false }
  const text = readFileSync(path, "utf-8")
  let meta: Record<string, unknown> = {}
  let body = text
  try {
    ;({ meta, body } = splitFrontMatter(text))
  } catch {
    // a broken front matter still leaves the body readable; doctor reports it
  }
  const tools: Record<string, string> = {}
  if (isMap(meta.tools))
    for (const [k, v] of Object.entries(meta.tools))
      if (v !== null && String(v).trim()) tools[k] = String(v).trim()
  const inShort = section(body, "In short")
    .split("\n")
    .filter((l) => !l.trim().startsWith("<!--"))
    .slice(0, 12)
    .join("\n")
    .trim()
  return { path, exists: true, tools, inShort, placeholder: /\(to fill in\)|TODO/i.test(inShort) || !inShort }
}
