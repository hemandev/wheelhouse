// Markdown to HTML for record pages: GFM through @mdx-js/mdx in plain-Markdown mode, rendered with React on the
// server. The rehype plugin here (also used by reports) gives headings ids and anchor links, wraps tables so they
// scroll on a phone, and lets the caller rewrite relative links.

import { evaluateSync } from "@mdx-js/mdx"
import { createElement } from "react"
import * as runtime from "react/jsx-runtime"
import { renderToStaticMarkup } from "react-dom/server"
import rehypeRaw from "rehype-raw"
import remarkGfm from "remark-gfm"
import { slugify } from "./util.ts"

interface HNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HNode[]
}

export interface Heading {
  depth: number
  id: string
  text: string
}

export interface RehypeOptions {
  // Rewrite a relative href or src; return it unchanged to keep it.
  link?: (href: string, attr: "href" | "src") => string
  // Drop a leading h1 (the page header shows the title).
  dropTitle?: boolean
  headings?: Heading[]
}

export function textOf(node: HNode): string {
  if (node.type === "text") return node.value ?? ""
  return (node.children ?? []).map(textOf).join("")
}

const isRelative = (href: string) =>
  href !== "" && !href.startsWith("#") && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("//")

export function rehypeWheelhouse(opts: RehypeOptions = {}) {
  return (tree: HNode) => {
    const used = new Set<string>()
    if (opts.dropTitle) {
      const kids = tree.children ?? []
      const first = kids.findIndex((n) => n.type === "element" || (n.type === "text" && n.value?.trim()))
      if (first !== -1 && kids[first]?.tagName === "h1") kids.splice(first, 1)
    }
    const visit = (node: HNode, parent: HNode | null) => {
      if (node.type === "element") {
        const tag = node.tagName ?? ""
        node.properties ??= {}
        const props = node.properties
        if (/^h[1-6]$/.test(tag)) {
          const text = textOf(node).trim()
          let id = typeof props.id === "string" ? props.id : slugify(text)
          if (used.has(id)) {
            let n = 2
            while (used.has(`${id}-${n}`)) n++
            id = `${id}-${n}`
          }
          used.add(id)
          props.id = id
          opts.headings?.push({ depth: Number(tag[1]), id, text })
          node.children = [
            ...(node.children ?? []),
            {
              type: "element",
              tagName: "a",
              properties: { className: ["anchor"], href: `#${id}`, ariaLabel: `Link to ${text}` },
              children: [{ type: "text", value: "#" }],
            },
          ]
        }
        if (opts.link) {
          for (const attr of ["href", "src"] as const) {
            const v = props[attr]
            if (typeof v === "string" && isRelative(v)) props[attr] = opts.link(v, attr)
          }
        }
        if (tag === "table" && parent && parent.tagName !== "div") {
          const kids = parent.children ?? []
          const i = kids.indexOf(node)
          kids[i] = {
            type: "element",
            tagName: "div",
            properties: { className: ["wh-table"] },
            children: [node],
          }
        }
      }
      for (const child of node.children ?? []) visit(child, node)
    }
    visit(tree, null)
  }
}

export interface Rendered {
  html: string
  headings: Heading[]
}

export function renderMarkdown(md: string, opts: Omit<RehypeOptions, "headings"> = {}): Rendered {
  const headings: Heading[] = []
  const mod = evaluateSync(md, {
    ...runtime,
    format: "md",
    remarkPlugins: [remarkGfm],
    // Raw HTML in record Markdown (<details>, tables with attributes) passes through to the page. It is the
    // ops repo's own content, rendered like the Markdown around it.
    rehypePlugins: [rehypeRaw, [rehypeWheelhouse, { ...opts, headings }]],
  })
  const html = renderToStaticMarkup(createElement(mod.default))
  return { html, headings }
}

// Plain text of rendered HTML, for the search index.
export function plainText(html: string): string {
  return (
    html
      .replaceAll(/<a class="anchor"[^>]*>#<\/a>/g, "")
      .replaceAll(/<(script|style)[\s\S]*?<\/\1>/g, " ")
      .replaceAll(/<svg[\s\S]*?<\/svg>/g, " ")
      // Inline tags join their text to the words around them; block tags separate it.
      .replaceAll(/<\/?(?:a|code|em|strong|b|i|span|mark|kbd|sub|sup|abbr|small)\b[^>]*>/g, "")
      .replaceAll(/<[^>]+>/g, " ")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#x27;", "'")
      .replaceAll("&amp;", "&")
      .replaceAll(/\s+/g, " ")
      .replaceAll(/ ([.,;:!?)])/g, "$1")
      .trim()
  )
}
