// Turns a report's report.mdx (and its data.ts) into a module this process can import. Bun.build bundles the
// report's own files (components/*.tsx, other .mdx); every bare import (react, "@wheelhouse/report", Plot) stays
// external and points at this site's node_modules, so the report shares one React with the renderer and needs no
// install of its own.

import { compile } from "@mdx-js/mdx"
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import remarkGfm from "remark-gfm"
import { rehypeWheelhouse } from "../markdown.ts"
import { readFrontMatter } from "../records.ts"
import { kitEntry, opsRoot } from "./ops.ts"
import { hashText } from "./state.ts"

const SITE_DIR = resolve(import.meta.dir, "../..")
const PRIMITIVES = realpathSync(join(import.meta.dir, "primitives.tsx"))

export class CompileError extends Error {
  override name = "CompileError"
}

// ```mermaid fences become <Diagram code="..." caption="..."/>; caption and width come from the fence's meta, as
// in ```mermaid wide caption="How a request flows".
interface MdNode {
  type: string
  lang?: string | null
  meta?: string | null
  value?: string
  children?: MdNode[]
  [k: string]: unknown
}

function remarkMermaid() {
  return (tree: MdNode) => {
    const visit = (node: MdNode) => {
      const kids = node.children ?? []
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i]
        if (k?.type === "code" && k.lang === "mermaid") {
          const caption = k.meta?.match(/caption=(?:"([^"]*)"|'([^']*)')/)
          const attributes = [{ type: "mdxJsxAttribute", name: "code", value: k.value ?? "" }]
          const text = caption?.[1] ?? caption?.[2]
          if (text) attributes.push({ type: "mdxJsxAttribute", name: "caption", value: text })
          const width = k.meta?.replace(caption?.[0] ?? "", "").match(/\b(wide|full)\b/)?.[1]
          if (width) attributes.push({ type: "mdxJsxAttribute", name: "width", value: width })
          kids[i] = { type: "mdxJsxFlowElement", name: "Diagram", attributes, children: [] }
        } else if (k) visit(k)
      }
    }
    visit(tree)
  }
}

// Make `data` (the data step's result) a free variable in the MDX: `{data.total}` instead of `{props.data.total}`.
interface EsNode {
  type: string
  [k: string]: unknown
}

function recmaData() {
  return (program: EsNode) => {
    const body = program.body as EsNode[]
    const declares = (n: EsNode): boolean => {
      const decl = (n.type === "ExportNamedDeclaration" ? n.declaration : n) as EsNode | null
      if (!decl || decl.type !== "VariableDeclaration") return false
      return (decl.declarations as { id: { name?: string } }[]).some((d) => d.id.name === "data")
    }
    if (body.some(declares)) return
    const fn = body.find(
      (n) => n.type === "FunctionDeclaration" && (n.id as { name: string }).name === "_createMdxContent",
    )
    if (!fn) return
    const block = fn.body as { body: EsNode[] }
    block.body.unshift({
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: { type: "Identifier", name: "data" },
          init: {
            type: "LogicalExpression",
            operator: "??",
            left: {
              type: "MemberExpression",
              object: { type: "Identifier", name: "props" },
              property: { type: "Identifier", name: "data" },
              computed: false,
              optional: false,
            },
            right: { type: "ObjectExpression", properties: [] },
          },
        },
      ],
    })
  }
}

export async function compileMdx(path: string): Promise<string> {
  const raw = readFileSync(path, "utf-8")
  const fm = readFrontMatter(raw)
  const offset = raw.replaceAll("\r\n", "\n").length - fm.body.length
  const lineOffset = raw.replaceAll("\r\n", "\n").slice(0, offset).split("\n").length - 1
  try {
    const out = await compile(
      { value: fm.body, path },
      {
        jsxImportSource: "react",
        remarkPlugins: [remarkGfm, remarkMermaid],
        rehypePlugins: [[rehypeWheelhouse, {}]],
        recmaPlugins: [recmaData],
        providerImportSource: undefined,
      },
    )
    return String(out)
  } catch (error) {
    const err = error as {
      line?: number
      column?: number
      place?: { line?: number; column?: number; start?: { line?: number; column?: number } }
      reason?: string
      message: string
    }
    let reason = err.reason ?? err.message
    let at = err.place?.start ?? err.place ?? { line: err.line, column: err.column }
    // Some parse errors carry their position only in the text: "... (4:1-4:11)".
    const inText = reason.match(/\s*\((\d+):(\d+)(?:-\d+:\d+)?\)\s*$/)
    if (inText) {
      reason = reason.slice(0, inText.index)
      at = at.line ? at : { line: Number(inText[1]), column: Number(inText[2]) }
    }
    const where = at.line ? `:${at.line + lineOffset}:${at.column ?? 0}` : ""
    throw new CompileError(`${path}${where}: ${reason}`)
  }
}

const external = (spec: string, importer: string): string | null => {
  if (spec === "@wheelhouse/report") return PRIMITIVES
  if (spec === "@ops/report" || spec.startsWith("@ops/report/")) return null
  if (spec.startsWith(".") || spec.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(spec)) return null
  if (spec.startsWith("node:") || spec.startsWith("bun:")) return spec
  try {
    return Bun.resolveSync(spec, SITE_DIR)
  } catch {
    throw new CompileError(
      `${importer}: cannot import "${spec}". Reports can import "@wheelhouse/report", "@ops/report" (the ops repo's report kit), the site's own packages (react, @observablehq/plot) and files in the report folder.`,
    )
  }
}

// Bundle `entry` (an .mdx or .ts file) and import it.
export async function bundleImport(entry: string): Promise<Record<string, unknown>> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    jsx: { runtime: "automatic", importSource: "react", development: false },
    throw: false,
    plugins: [
      {
        name: "wheelhouse-report",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === "entry-point-build") return
            // The ops repo's own components: bundled with the report (they are source, not a package), their
            // bare imports resolved by this same rule.
            if (args.path === "@ops/report" || args.path.startsWith("@ops/report/")) {
              const file = kitEntry(opsRoot(entry), args.path)
              if (!file)
                throw new CompileError(
                  `${args.importer}: "${args.path}" needs the ops repo's report kit (reports.kit in config.yaml, default report-kit/ with an index.tsx)`,
                )
              return { path: file }
            }
            const path = external(args.path, args.importer)
            return path ? { path, external: true } : undefined
          })
          b.onLoad({ filter: /\.mdx$/ }, async (args) => ({
            contents: await compileMdx(args.path),
            loader: "js",
          }))
        },
      },
    ],
  })
  if (!result.success) {
    const msgs = result.logs.map((l) => {
      const pos = l.position?.line ? `${l.position.file}:${l.position.line}:${l.position.column}: ` : ""
      return `${pos}${l.message}`
    })
    throw new CompileError(msgs.join("\n") || `could not build ${entry}`)
  }
  const out = result.outputs[0]
  if (!out) throw new CompileError(`could not build ${entry}`)
  const code = await out.text()
  const dir = join(tmpdir(), "wheelhouse-report")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${hashText(entry + code)}.mjs`)
  writeFileSync(file, code)
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>
}

export const siteDir = SITE_DIR
export const nodeModule = (spec: string) => dirname(Bun.resolveSync(spec, SITE_DIR))
