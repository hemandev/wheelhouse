// The site's frame (header, footer, theme, scripts) and the small pieces every page uses: status pills, kind
// labels, author chips, dates. Pages are rendered on the server; every link is relative to the page (`rel` is the
// way back to the site root), so the output works under any path, on any static host, or from file://.

import type { CSSProperties, ReactNode } from "react"
import type { SiteConfig } from "../config.ts"
import { kindInfo } from "../records.ts"
import type { Kind, RecordEntry, Status } from "../records.ts"
import { formatDate, localDate, relativeDay, slugify } from "../util.ts"
import { familyOf } from "./forms.ts"

export interface PageContext {
  config: SiteConfig
  rel: string
  now: Date
  privateBuild: boolean
}

// Sets the theme before the first paint, so a reader who chose dark never sees a light flash.
const THEME_INIT = `try{var t=localStorage.getItem("wh-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`

export function Html({
  html,
  className,
  as = "div",
}: {
  html: string
  className?: string
  as?: "div" | "article" | "span"
}) {
  const Tag = as
  // oxlint-disable-next-line react/no-danger -- HTML rendered by this build from the records' own Markdown
  return <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />
}

function Wheel() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle cx="12" cy="12" r="6.2" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="1.8" fill="currentColor" />
      <path
        d="M12 1.8v4M12 18.2v4M1.8 12h4M18.2 12h4M4.8 4.8l2.8 2.8M16.4 16.4l2.8 2.8M4.8 19.2l2.8-2.8M16.4 7.6l2.8-2.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  )
}

export type Nav =
  "home" | "investigations" | "workstreams" | "reports" | "activity" | "people" | "search" | ""

export function Layout(props: {
  ctx: PageContext
  title: string
  description?: string
  nav?: Nav
  children: ReactNode
  head?: ReactNode
  scripts?: string[]
  bodyClass?: string
}) {
  const { ctx, nav = "" } = props
  const { rel, config } = ctx
  const pageTitle = props.title === config.title ? config.title : `${props.title} · ${config.title}`
  const link = (to: Nav, href: string, label: string) => (
    <a href={rel + href} aria-current={nav === to ? "page" : undefined}>
      {label}
    </a>
  )
  return (
    <html lang="en" data-rel={rel}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta name="generator" content="wheelhouse" />
        {ctx.privateBuild ? <meta name="robots" content="noindex" /> : null}
        <title>{pageTitle}</title>
        {props.description ? <meta name="description" content={props.description} /> : null}
        {/* oxlint-disable-next-line react/no-danger -- a constant */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        <link rel="stylesheet" href={`${rel}assets/site.css`} />
        {props.head}
      </head>
      <body className={props.bodyClass}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {ctx.privateBuild ? (
          <div className="private-banner" role="note">
            Private preview: this build includes records that are not shared. Do not publish it.
          </div>
        ) : null}
        <header className="site-header">
          <div className="site-header-inner">
            <a className="brand" href={`${rel}index.html`}>
              <Wheel />
              <span>{config.title}</span>
            </a>
            <nav className="site-nav" aria-label="Main">
              {link("home", "index.html", "Home")}
              {link("investigations", "investigations/index.html", "Investigations")}
              {link("workstreams", "workstreams/index.html", "Workstreams")}
              {link("reports", "reports/index.html", "Reports")}
              {link("activity", "activity/index.html", "Activity")}
              {link("people", "people/index.html", "People")}
              <a
                className="search-link"
                href={`${rel}search/index.html`}
                aria-current={nav === "search" ? "page" : undefined}
                data-palette-open=""
              >
                <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                  <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <path d="m13 13 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                <span>Search</span>
                <kbd className="search-kbd">⌘K</kbd>
              </a>
              <button className="theme-toggle" type="button" aria-label="Switch to dark theme" hidden>
                <svg className="icon-moon" viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
                  <path d="M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7Z" fill="currentColor" />
                </svg>
                <svg className="icon-sun" viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
                  <circle cx="10" cy="10" r="3.6" fill="currentColor" />
                  <path
                    d="M10 1.5v2.2M10 16.3v2.2M1.5 10h2.2M16.3 10h2.2M4 4l1.6 1.6M14.4 14.4 16 16M4 16l1.6-1.6M14.4 5.6 16 4"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </nav>
          </div>
        </header>
        <main id="main" className="page" tabIndex={-1}>
          {props.children}
        </main>
        <footer className="site-footer">
          <div className="site-footer-inner">
            <span>
              Built {formatDate(localDate(ctx.now))} with wheelhouse
              {config.repoUrl ? (
                <>
                  {" · "}
                  <a href={config.repoUrl}>View source</a>
                </>
              ) : null}
            </span>
            <span className="footer-hint">
              Press <kbd>⌘</kbd> <kbd>K</kbd> or <kbd>/</kbd> to search
            </span>
          </div>
        </footer>
        <script src={`${rel}assets/site.js`} defer />
        {(props.scripts ?? []).map((s) => (
          <script key={s} type="module" src={rel + s} />
        ))}
      </body>
    </html>
  )
}

export function StatusPill({ status }: { status: Status }) {
  return <span className={`pill pill-${status}`}>{status}</span>
}

export function PrivatePill({ record }: { record: RecordEntry }) {
  return record.share ? null : (
    <span className="pill pill-private" title="share: false: not in a published site">
      private
    </span>
  )
}

export function KindLabel({ kind, form }: { kind: Kind; form?: string }) {
  const family = familyOf({ kind, form: form ?? "" })
  const label = family
    ? family.label
    : kind === "report" && form && form !== "free"
      ? `Report · ${form.replace("-", " ")}`
      : kindInfo(kind).label
  return <span className={`kind kind-${kind}`}>{label}</span>
}

export function hue(name: string): number {
  let h = 0
  for (const c of name) h = (h * 31 + (c.codePointAt(0) ?? 0)) % 360
  return h
}

export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
  const s = parts.length > 1 ? `${parts[0]?.[0]}${parts.at(-1)?.[0]}` : (parts[0] ?? "?").slice(0, 2)
  return s.toUpperCase()
}

export function personHref(name: string) {
  return `people/${slugify(name)}.html`
}

export function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "lg" }) {
  return (
    <span
      className={`avatar avatar-${size}`}
      style={{ "--hue": hue(name) } as CSSProperties}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  )
}

export function Author({ name, rel }: { name: string; rel: string }) {
  if (!name) return null
  return (
    <a className="author" href={rel + personHref(name)}>
      <Avatar name={name} />
      <span>{name}</span>
    </a>
  )
}

export function When({ date, now, prefix }: { date: string; now: Date; prefix?: string }) {
  if (!date) return null
  return (
    <time dateTime={date} title={formatDate(date)}>
      {prefix}
      {relativeDay(date, now)}
    </time>
  )
}

export function recordHref(r: RecordEntry) {
  return `${r.path}/index.html`
}

export function Crumbs({ items }: { items: { href?: string; label: string }[] }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol>
        {items.map((it) => (
          <li key={it.label}>
            {it.href ? <a href={it.href}>{it.label}</a> : <span aria-current="page">{it.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  )
}
