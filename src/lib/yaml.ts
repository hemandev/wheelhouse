// YAML through Bun's built-in parser, plus what it does not do for us: duplicate keys are errors (with the
// line), one document per file, and front matter in Markdown files edited line by line so comments survive.

export class YamlError extends Error {
  override name = "YamlError"
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(line ? `line ${line}: ${message}` : message)
  }
}

export type Yaml = null | boolean | number | string | Yaml[] | { [key: string]: Yaml }
export type YamlMap = Record<string, Yaml>

const KEY = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#'"\-[\]{}][^:#]*?|-[^\s:#][^:#]*?))\s*:(?:\s|$)/

/** Duplicate keys in block mappings, which Bun's parser silently resolves to the last one. */
function checkDuplicates(text: string) {
  const scopes: { indent: number; keys: Set<string> }[] = []
  let blockScalarIndent = -1
  const lines = text.split(/\r?\n/)
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n] ?? ""
    const body = raw.trimStart()
    const indent = raw.length - body.length
    if (!body || body.startsWith("#")) continue
    if (blockScalarIndent >= 0) {
      if (indent > blockScalarIndent) continue
      blockScalarIndent = -1
    }
    if (body === "---" || body === "...") {
      scopes.length = 0
      continue
    }
    let content = body
    let keyIndent = indent
    while (content.startsWith("- ") || content === "-") {
      keyIndent += content.length > 1 ? 2 : 1
      while ((scopes.at(-1)?.indent ?? -1) >= keyIndent) scopes.pop()
      scopes.push({ indent: keyIndent, keys: new Set() })
      content = content.slice(2).trimStart()
    }
    while ((scopes.at(-1)?.indent ?? -1) > keyIndent) scopes.pop()
    const m = KEY.exec(content)
    if (!m) continue
    const key = m[1] ?? m[2]?.replaceAll("''", "'") ?? m[3]?.trim() ?? ""
    let scope = scopes.at(-1)
    if (!scope || scope.indent !== keyIndent) {
      scope = { indent: keyIndent, keys: new Set() }
      scopes.push(scope)
    }
    if (scope.keys.has(key)) throw new YamlError(`duplicate key: ${key}`, n + 1)
    scope.keys.add(key)
    if (/:\s*[|>][-+0-9]*\s*(#.*)?$/.test(content)) blockScalarIndent = keyIndent
  }
}

/** Parse one YAML document. An empty document is an empty mapping. */
export function parse(text: string): Yaml {
  checkDuplicates(text)
  let value: unknown
  try {
    value = Bun.YAML.parse(text)
  } catch (error) {
    throw new YamlError(
      String((error as Error).message ?? error).replace(/^YAML Parse error:\s*/, "parse error: "),
    )
  }
  if (Array.isArray(value) && /^---\s*$/m.test(text.replace(/^\s*---\s*\n/, "")))
    throw new YamlError("multiple documents are not supported")
  return (value ?? {}) as Yaml
}

/** Parse a file whose top level must be a mapping. */
export function parseMap(text: string, where = "file"): YamlMap {
  const v = parse(text)
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw new YamlError(`${where}: the top level must be a mapping`)
  return v
}

export function stringify(value: unknown): string {
  return Bun.YAML.stringify(value, null, 2).replace(/\n*$/, "\n")
}

/** A scalar as it would appear after `key: `. */
export function scalar(value: unknown): string {
  return stringify(value).trim()
}

export interface FrontMatter {
  meta: YamlMap
  body: string
}

export function splitFrontMatter(text: string): FrontMatter {
  const lines = text.split(/(?<=\n)/)
  if ((lines[0] ?? "").trim() !== "---") return { meta: {}, body: text }
  for (let n = 1; n < lines.length; n++) {
    if ((lines[n] ?? "").trim() === "---") {
      const meta = parseMap(lines.slice(1, n).join(""), "front matter")
      return { meta, body: lines.slice(n + 1).join("") }
    }
  }
  throw new YamlError("front matter is not closed with ---")
}

/** Set one top-level key in front matter, keeping every other line as it was. */
export function setFrontMatterKey(text: string, key: string, value: unknown): string {
  return setFrontMatterLine(text, key, scalar(value))
}

/** Set one top-level key to a value already written as YAML on one line (e.g. a flow list). */
export function setFrontMatterLine(text: string, key: string, raw: string): string {
  const line = `${key}: ${raw}\n`
  if (!text.startsWith("---")) return `---\n${line}---\n${text}`
  const lines = text.split(/(?<=\n)/)
  for (let n = 1; n < lines.length; n++) {
    if ((lines[n] ?? "").trim() === "---") {
      const re = new RegExp(`^${key.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`)
      for (let j = 1; j < n; j++) {
        if (re.test(lines[j] ?? "")) {
          lines[j] = line
          return lines.join("")
        }
      }
      lines.splice(n, 0, line)
      return lines.join("")
    }
  }
  throw new YamlError("front matter is not closed with ---")
}

export function isMap(v: unknown): v is YamlMap {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

/** A list from a YAML list, a comma-separated string, or nothing. */
export function asList(value: unknown): string[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean)
  return String(value)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
}
