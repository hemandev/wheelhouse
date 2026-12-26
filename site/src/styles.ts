// The style layer in site/style/, concatenated: reports inline their part, the site ships all of it as one file.

import { readFileSync } from "node:fs"
import { join } from "node:path"

export const STYLE_DIR = join(import.meta.dir, "..", "style")

const read = (names: string[]) =>
  names.map((n) => readFileSync(join(STYLE_DIR, `${n}.css`), "utf-8").replaceAll("\r\n", "\n")).join("\n")

export function reportCss(): string {
  return read(["tokens", "base", "prose", "report", "print"])
}

export function siteCss(): string {
  return read(["tokens", "base", "prose", "report", "site", "print"])
}
