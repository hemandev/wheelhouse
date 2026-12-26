// The site's pages: home, kind indexes, record, report, session, people, person, activity, search, 404.

import type { ReactNode } from "react"
import { KINDS, kindInfo } from "../records.ts"
import type { KindSpec as KindSpecFull, ReportForm } from "../config.ts"
import type { Doc, Evidence, Kind, RecordEntry, Session } from "../records.ts"
import { daysSince, formatBytes, formatDate, plural } from "../util.ts"
import {
  Author,
  Avatar,
  Crumbs,
  Html,
  KindLabel,
  Layout,
  personHref,
  PrivatePill,
  recordHref,
  StatusPill,
  When,
} from "./layout.tsx"
import type { PageContext } from "./layout.tsx"
import { renderMarkdown } from "../markdown.ts"
import { allForms, byDate, familyOf } from "./forms.ts"
import { peopleOf, ticketRefs, trackerProjects } from "./search-index.ts"

export const MAX_EVIDENCE = 5 * 1024 * 1024

const encodePath = (rel: string) => rel.split("/").map(encodeURIComponent).join("/")

/**
 * Where an evidence Markdown note is also published as a page, relative to the record's `evidence/` folder
 * (`notes/x.md` → `notes/x.html`), so it reads like the rest of the record instead of as raw text. Null when it is
 * not: not Markdown, over 5 MB, or the record has an evidence file of that name already.
 */
export function evidencePage(r: RecordEntry, e: Evidence): string | null {
  if (!/\.md$/i.test(e.rel) || e.size > MAX_EVIDENCE) return null
  const page = `${e.rel.slice(0, -3)}.html`
  return r.evidence.some((x) => x.rel === page) ? null : page
}

// ---------------------------------------------------------------------------------------------------- pieces

/** A link in a session's Hand-off, relative to that session file, as a link from the page being built. */
function nextHref(href: string, r: RecordEntry, ctx: PageContext): string {
  if (/^[a-z][a-z0-9+.-]*:|^#|^\/\//i.test(href)) return href
  const url = new URL(href, `https://x/${r.path}/sessions/`)
  let path = decodeURIComponent(url.pathname.slice(1))
  if (/(^|\/)(investigation|plan|recipe)\.md$/.test(path)) path = path.replace(/[^/]+$/, "index.html")
  else if (path.endsWith(".md")) path = `${path.slice(0, -3)}.html`
  else if (path.endsWith("/")) path = `${path}index.html`
  return ctx.rel + path + url.hash
}

/** The next step as a reader sees it: inline Markdown (bold, code, links), not its source. */
function NextLine({ r, ctx }: { r: RecordEntry; ctx: PageContext }) {
  let html: string
  try {
    html = renderMarkdown(r.next, { link: (h) => nextHref(h, r, ctx) })
      .html.replace(/^<p>/, "")
      .replace(/<\/p>\s*$/, "")
  } catch {
    html = r.next.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  }
  return (
    <p className="row-next">
      {/* A span, not the default div: a div closes the <p> early and the text falls out of .row-next. */}
      <span className="row-next-label">Next</span> <Html as="span" html={html} />
    </p>
  )
}

/** What a list page's filter bar reads from a row. */
interface RowFacts {
  order: number
  refs: string[]
}

function RecordRow({
  r,
  ctx,
  showNext = true,
  showKind = true,
  facts,
}: {
  r: RecordEntry
  ctx: PageContext
  showNext?: boolean
  showKind?: boolean
  facts?: RowFacts
}) {
  const spec = extraSpec(r.kind)
  const data = facts
    ? {
        "data-path": recordHref(r),
        "data-status": r.status,
        "data-people": peopleOf(r).join("|"),
        "data-refs": facts.refs.join(" "),
        "data-created": r.date,
        "data-sessions": r.sessions.length,
        "data-order": facts.order,
      }
    : {}
  return (
    <li className="row" data-kind={r.kind} data-author={r.author} {...data}>
      <div className="row-main">
        <div className="row-top">
          {showKind ? <KindLabel kind={r.kind} form={r.form} /> : null}
          {r.status !== "open" ? <StatusPill status={r.status} /> : null}
          <PrivatePill record={r} />
          <IssueChip r={r} ctx={ctx} />
          <FacetChips r={r} keys={spec?.facets ?? []} />
        </div>
        <a className="row-title" href={ctx.rel + recordHref(r)}>
          {r.title}
        </a>
        {r.summary && r.summary !== r.title ? <p className="row-summary">{r.summary}</p> : null}
        {showNext && r.next ? <NextLine r={r} ctx={ctx} /> : null}
      </div>
      <div className="row-meta">
        <Author name={r.author} rel={ctx.rel} />
        {r.authors.filter((a) => a !== r.author).length ? (
          <span className="row-coauthors" title={r.authors.join(", ")}>
            {" "}
            +{r.authors.filter((a) => a !== r.author).length}
          </span>
        ) : null}
        <span className="row-when">
          <When date={r.lastActivity} now={ctx.now} />
          {r.sessions.length ? (
            <span className="row-sessions"> · {plural(r.sessions.length, "session")}</span>
          ) : null}
        </span>
      </div>
    </li>
  )
}

function ReportCard({ r, ctx }: { r: RecordEntry; ctx: PageContext }) {
  return (
    <li className="card" data-kind="report" data-author={r.author}>
      <p className="card-kicker">
        {r.form && r.form !== "free" ? <span>{r.form.replace("-", " ")}</span> : <span>report</span>}
        <span aria-hidden="true"> · </span>
        <time dateTime={r.date}>{formatDate(r.date)}</time>
        <PrivatePill record={r} />
      </p>
      <a className="card-title" href={ctx.rel + recordHref(r)}>
        {r.title}
      </a>
      {r.summary && r.summary !== r.title ? <p className="card-summary">{r.summary}</p> : null}
      <div className="card-foot">
        <Author name={r.author} rel={ctx.rel} />
      </div>
    </li>
  )
}

function Group({
  id,
  title,
  hint,
  records,
  ctx,
}: {
  id: string
  title: string
  hint?: string
  records: RecordEntry[]
  ctx: PageContext
}) {
  if (!records.length) return null
  return (
    <section className="group" aria-labelledby={id} data-group="">
      <h3 id={id} className="group-title">
        {title} <span className="count">{records.length}</span>
        {hint ? <span className="group-hint">{hint}</span> : null}
      </h3>
      <ul className="rows">
        {records.map((r) => (
          <RecordRow key={r.path} r={r} ctx={ctx} />
        ))}
      </ul>
    </section>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

/** Newest activity first: by day, then by the last change on the records branch within a day, then by title. */
const byActivity = (a: RecordEntry, b: RecordEntry) =>
  b.lastActivity.localeCompare(a.lastActivity) || b.changedAt - a.changedAt || a.title.localeCompare(b.title)

// ---------------------------------------------------------------------------------------------------- home

export function HomePage({ records, ctx }: { records: RecordEntry[]; ctx: PageContext }) {
  const { config, now } = ctx
  const builtin = new Set(KINDS.map((k) => k.kind))
  const work = (r: RecordEntry) => builtin.has(r.kind) && r.kind !== "report" && r.kind !== "recipe"
  const recipes = records.filter((r) => r.kind === "recipe").toSorted(byActivity)
  const live = records.filter((r) => r.status === "open" || r.status === "paused").toSorted(byActivity)
  const quiet = (r: RecordEntry) => daysSince(r.lastActivity, now) >= config.dormantDays
  const finished = live.filter((r) => r.status === "open" && r.looksFinished && work(r))
  const active = live.filter((r) => r.status === "open" && !r.looksFinished && !quiet(r) && work(r))
  const paused = live.filter((r) => r.status === "paused" && work(r))
  const dormant = live.filter((r) => r.status === "open" && !r.looksFinished && quiet(r) && work(r))
  const reports = records.filter((r) => r.kind === "report" && r.status !== "archived")
  // Each report family's newest entry leads the page; reports of no family get their own section further down.
  const latest = allForms()
    .map((f) => reports.filter((r) => familyOf(r) === f).toSorted(byDate)[0])
    .filter((r): r is RecordEntry => Boolean(r))
  const loose = reports.filter((r) => !familyOf(r)).toSorted(byActivity)
  const closed = records
    .filter((r) => (r.status === "done" || r.status === "archived") && work(r))
    .toSorted(byActivity)
    .slice(0, 8)
  const last = records
    .map((r) => r.lastActivity)
    .toSorted()
    .at(-1)
  const workers = live.filter(work)
  const authors = [...new Set(workers.map((r) => r.author).filter(Boolean))].toSorted()
  const kinds = KINDS.filter((k) => workers.some((r) => r.kind === k.kind))
  // An ops repo's own kinds (site.kinds): the newest few, after the work.
  const extras = ctxKinds()
    .map((spec) => ({ spec, list: records.filter((r) => r.kind === spec.name).toSorted(byDate) }))
    .filter((x) => x.list.length)
  const stats: [number, string][] = [
    [live.filter((r) => r.status === "open" && work(r)).length, "open"],
    [paused.length, "paused"],
    [reports.length, reports.length === 1 ? "report" : "reports"],
    ...extras.map((x): [number, string] => [
      x.list.length,
      (x.list.length === 1 ? x.spec.label : x.spec.plural).toLowerCase(),
    ]),
  ]
  return (
    <Layout ctx={ctx} title={config.title} description={config.description} nav="home">
      <section className="hero">
        <h1>{config.title}</h1>
        <p className="lede">
          {config.description ||
            "What we are looking into, what we are changing, and what we found: written as we go."}
        </p>
        <p className="stats">
          {stats
            .filter(([n, label]) => n > 0 || label === "open")
            .map(([n, label]) => (
              <span key={label}>
                <strong>{n}</strong> {label}
              </span>
            ))}
          {last ? (
            <span>
              last activity{" "}
              <strong>
                <When date={last} now={now} />
              </strong>
            </span>
          ) : null}
        </p>
      </section>

      {records.length === 0 ? (
        <Empty>
          Nothing is published yet. A record appears here once it is shared: <code>share: true</code> in its
          front matter.
        </Empty>
      ) : null}

      {latest.length ? (
        <section className="section" aria-labelledby="latest-h">
          <div className="section-head">
            <h2 id="latest-h">Latest</h2>
            <a href={`${ctx.rel}reports/index.html`}>All reports</a>
          </div>
          <ul className="cards cards-latest">
            {latest.map((r) => (
              <FamilyCard key={r.path} r={r} ctx={ctx} />
            ))}
          </ul>
        </section>
      ) : null}

      {workers.length ? (
        <section className="section" aria-labelledby="work-h" data-filterable="">
          <div className="section-head">
            <h2 id="work-h">Open work</h2>
            <div className="filters" role="group" aria-label="Filter open work" hidden>
              <button type="button" className="chip" aria-pressed="true" data-filter-kind="">
                All
              </button>
              {kinds.length > 1
                ? kinds.map((k) => (
                    <button
                      key={k.kind}
                      type="button"
                      className="chip"
                      aria-pressed="false"
                      data-filter-kind={k.kind}
                    >
                      {k.plural}
                    </button>
                  ))
                : null}
              {authors.length > 1 ? (
                <select className="chip-select" aria-label="Filter by person" data-filter-author="">
                  <option value="">Everyone</option>
                  {authors.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>
          <Group id="g-active" title="Active" records={active} ctx={ctx} />
          <Group id="g-paused" title="Paused" hint="waiting on something" records={paused} ctx={ctx} />
          <Group
            id="g-finished"
            title="Looks finished"
            hint="every step ticked, or a conclusion written"
            records={finished}
            ctx={ctx}
          />
          <Group
            id="g-quiet"
            title="Quiet"
            hint={`no session for ${config.dormantDays}+ days`}
            records={dormant}
            ctx={ctx}
          />
          <p className="empty filter-empty" hidden>
            Nothing matches this filter.
          </p>
        </section>
      ) : null}

      {loose.length ? (
        <section className="section" aria-labelledby="reports-h">
          <div className="section-head">
            <h2 id="reports-h">Reports</h2>
            <a href={`${ctx.rel}reports/index.html`}>All reports</a>
          </div>
          <ul className="cards">
            {loose.slice(0, 6).map((r) => (
              <ReportCard key={r.path} r={r} ctx={ctx} />
            ))}
          </ul>
        </section>
      ) : null}

      {recipes.length ? (
        <section className="section" aria-labelledby="recipes-h">
          <div className="section-head">
            <h2 id="recipes-h">Recipes</h2>
            <a href={`${ctx.rel}recipes/index.html`}>All recipes</a>
          </div>
          <ul className="rows">
            {recipes.map((r) => (
              <RecordRow key={r.path} r={r} ctx={ctx} showKind={false} />
            ))}
          </ul>
        </section>
      ) : null}

      {extras.map(({ spec, list }) => (
        <section className="section" key={spec.name} aria-labelledby={`extra-${spec.name}`}>
          <div className="section-head">
            <h2 id={`extra-${spec.name}`}>{spec.plural}</h2>
            <a href={`${ctx.rel}${spec.folder}/index.html`}>
              {spec.series ? "Archive" : `All ${spec.plural.toLowerCase()}`}
            </a>
          </div>
          <ul className="rows">
            {(spec.series ? list.slice(0, 3) : list.slice(0, 6)).map((r) => (
              <RecordRow key={r.path} r={r} ctx={ctx} showKind={false} />
            ))}
          </ul>
        </section>
      ))}

      {closed.length ? (
        <section className="section" aria-labelledby="closed-h">
          <div className="section-head">
            <h2 id="closed-h">Recently closed</h2>
          </div>
          <ul className="rows rows-compact">
            {closed.map((r) => (
              <RecordRow key={r.path} r={r} ctx={ctx} showNext={false} />
            ))}
          </ul>
        </section>
      ) : null}
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- report families

/** Front-matter values a family shows as chips (`facets`), as text. */
function facetValues(r: RecordEntry, keys: readonly string[]): [string, string][] {
  return keys
    .map((k): [string, string] => [k, String(r.meta[k] ?? "").trim()])
    .filter(([, v]) => v && v !== "undefined")
}

/** A family's newest entry, as a card: its family, date, title, summary and facets. */
function FamilyCard({ r, ctx }: { r: RecordEntry; ctx: PageContext }) {
  const f = familyOf(r)
  return (
    <li className="card card-family" data-kind="report" data-form={r.form}>
      <p className="card-kicker">
        <span>{f?.label ?? "Report"}</span>
        <span aria-hidden="true"> · </span>
        <time dateTime={r.date}>{formatDate(r.date)}</time>
        <PrivatePill record={r} />
      </p>
      <a className="card-title" href={ctx.rel + recordHref(r)}>
        {r.title}
      </a>
      {r.summary && r.summary !== r.title ? <p className="card-summary">{r.summary}</p> : null}
      <p className="card-chips">
        {facetValues(r, f?.facets ?? []).map(([k, v]) => (
          <span className="chip" key={k} title={k}>
            {v}
          </span>
        ))}
        <When date={r.date} now={ctx.now} />
      </p>
    </li>
  )
}

/** One entry of a family, in its list: date, title, summary, facets. No kind label: the section says it. */
function FamilyRow({ r, ctx, latest = false }: { r: RecordEntry; ctx: PageContext; latest?: boolean }) {
  const f = familyOf(r)
  // In a list grouped by a key (per), the group heading already says its value.
  const facets = (f?.facets ?? []).filter((k) => k !== f?.per)
  return (
    <li className="row row-family" data-kind="report" data-form={r.form} data-author={r.author}>
      <div className="row-date">
        <time dateTime={r.date}>{formatDate(r.date)}</time>
      </div>
      <div className="row-main">
        <div className="row-top">
          {latest ? <span className="pill pill-latest">latest</span> : null}
          <PrivatePill record={r} />
          {facetValues(r, facets).map(([k, v]) => (
            <span className="chip" key={k} title={k}>
              {v}
            </span>
          ))}
        </div>
        <a className="row-title" href={ctx.rel + recordHref(r)}>
          {r.title}
        </a>
        {r.summary && r.summary !== r.title ? <p className="row-summary">{r.summary}</p> : null}
      </div>
    </li>
  )
}

/** Entries grouped by a front-matter key (`per`), newest first in each group. */
function perGroups(list: RecordEntry[], key: string): { value: string; rows: RecordEntry[] }[] {
  const values = [...new Set(list.map((r) => String(r.meta[key] ?? "").trim() || "other"))].toSorted()
  return values.map((value) => ({
    value,
    rows: list.filter((r) => (String(r.meta[key] ?? "").trim() || "other") === value).toSorted(byDate),
  }))
}

/** reports/index.html: every family as a section (its newest few), then the reports of no family. */
export function ReportsHubPage({ records, ctx }: { records: RecordEntry[]; ctx: PageContext }) {
  const reports = records.filter((r) => r.kind === "report")
  const families = allForms()
    .map((f) => ({ f, list: reports.filter((r) => familyOf(r) === f).toSorted(byDate) }))
    .filter((x) => x.list.length)
  const loose = reports.filter((r) => !familyOf(r)).toSorted(byActivity)
  return (
    <Layout ctx={ctx} title="Reports" nav="reports">
      <Crumbs items={[{ href: `${ctx.rel}index.html`, label: "Home" }, { label: "Reports" }]} />
      <header className="page-head">
        <h1>Reports</h1>
        <p className="lede">
          {plural(reports.length, "report")}
          {families.length
            ? ` · ${families.map((x) => x.f.plural.toLowerCase()).join(", ")}${loose.length ? " and more" : ""}`
            : ""}
        </p>
      </header>
      {families.map(({ f, list }) => (
        <section className="section" key={f.name} aria-labelledby={`family-${f.name}`}>
          <div className="section-head">
            <h2 id={`family-${f.name}`}>
              {f.plural} <span className="count">{list.length}</span>
            </h2>
            <a href={`${ctx.rel}reports/${f.folder}/index.html`}>
              {f.series ? "Archive" : `All ${f.plural.toLowerCase()}`}
            </a>
          </div>
          {f.per ? (
            perGroups(list, f.per).map((g) => (
              <section className="group" key={g.value}>
                <h3 className="group-title">
                  {g.value} <span className="count">{g.rows.length}</span>
                </h3>
                <ul className="rows">
                  {g.rows.slice(0, 3).map((r, i) => (
                    <FamilyRow key={r.path} r={r} ctx={ctx} latest={i === 0} />
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <ul className="rows">
              {list.slice(0, f.series ? 5 : 8).map((r, i) => (
                <FamilyRow key={r.path} r={r} ctx={ctx} latest={f.series && i === 0} />
              ))}
            </ul>
          )}
        </section>
      ))}
      {loose.length || !families.length ? (
        <section className="section" aria-labelledby="loose-h">
          {families.length ? (
            <div className="section-head">
              <h2 id="loose-h">Other reports</h2>
            </div>
          ) : null}
          {loose.length ? (
            <ul className="cards">
              {loose.map((r) => (
                <ReportCard key={r.path} r={r} ctx={ctx} />
              ))}
            </ul>
          ) : (
            <Empty>None yet.</Empty>
          )}
        </section>
      ) : null}
    </Layout>
  )
}

export const FAMILY_PAGE = 20

/** reports/<family>/: every entry, newest first; a series is paged, a `per` family grouped. */
export function FamilyIndexPage({
  form,
  records,
  ctx,
  page,
  pages,
}: {
  form: ReportForm
  records: RecordEntry[]
  ctx: PageContext
  /** 1-based page number; 0 means every entry on one page. */
  page: number
  pages: number
}) {
  const all = records.filter((r) => familyOf(r) === form).toSorted(byDate)
  const rows = page === 0 ? all : all.slice((page - 1) * FAMILY_PAGE, page * FAMILY_PAGE)
  const base = `${ctx.rel}reports/${form.folder}/`
  const href = (p: number) => (p === 1 ? `${base}index.html` : `${base}page-${p}.html`)
  return (
    <Layout ctx={ctx} title={form.plural} nav="reports">
      <Crumbs
        items={[
          { href: `${ctx.rel}index.html`, label: "Home" },
          { href: `${ctx.rel}reports/index.html`, label: "Reports" },
          { label: form.plural },
        ]}
      />
      <header className="page-head">
        <h1>{form.plural}</h1>
        <p className="lede">
          {plural(all.length, form.label.toLowerCase())}
          {form.series ? " · newest first" : ""}
        </p>
      </header>
      {form.per ? (
        perGroups(all, form.per).map((g) => (
          <section className="group" key={g.value}>
            <h3 className="group-title">
              {g.value} <span className="count">{g.rows.length}</span>
            </h3>
            <ul className="rows">
              {g.rows.map((r, i) => (
                <FamilyRow key={r.path} r={r} ctx={ctx} latest={i === 0} />
              ))}
            </ul>
          </section>
        ))
      ) : rows.length ? (
        <ul className="rows">
          {rows.map((r, i) => (
            <FamilyRow key={r.path} r={r} ctx={ctx} latest={page <= 1 && i === 0 && form.series} />
          ))}
        </ul>
      ) : (
        <Empty>None yet.</Empty>
      )}
      {!form.per && pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {page === 0 ? (
            <a href={href(1)}>paged</a>
          ) : (
            <>
              {page > 1 ? <a href={href(page - 1)}>← newer</a> : <span />}
              <a href={`${base}all.html`}>all on one page</a>
              {page < pages ? <a href={href(page + 1)}>older →</a> : <span />}
            </>
          )}
        </nav>
      ) : null}
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- kind index

/** The spec the ops repo declared for an extra kind (site.kinds), or none for a built-in one. */
function extraSpec(kind: Kind): KindSpecFull | undefined {
  return ctxKinds().find((x) => x.name === kind)
}

// The page components see the config only through PageContext; the extra specs ride along on it.
function ctxKinds(): KindSpecFull[] {
  return currentKinds
}
let currentKinds: KindSpecFull[] = []
export function setExtraKinds(specs: readonly KindSpecFull[]) {
  currentKinds = [...specs]
}

export function KindIndexPage({
  kind,
  records,
  ctx,
}: {
  kind: Kind
  records: RecordEntry[]
  ctx: PageContext
}) {
  const k = kindInfo(kind)
  const spec = ctxKinds().find((x) => x.name === kind)
  const list = records.filter((r) => r.kind === kind).toSorted(byActivity)
  const groups =
    spec?.per && list.some((r) => String(r.meta[spec.per] ?? "").trim())
      ? [...new Set(list.map((r) => String(r.meta[spec.per] ?? "").trim()).filter(Boolean))]
          .toSorted()
          .map((value) => ({
            value,
            rows: list.filter((r) => String(r.meta[spec.per] ?? "").trim() === value),
          }))
      : []
  // Rows carry what the filter bar reads; the bar itself appears once the script runs.
  const filterable = kind !== "report" && list.length > 0
  const projects = trackerProjects(records)
  const facts = new Map(list.map((r, order) => [r.path, { order, refs: ticketRefs(r, projects) }]))
  const row = (r: RecordEntry) => <RecordRow key={r.path} r={r} ctx={ctx} facts={facts.get(r.path)} />
  const body = groups.length ? (
    groups.map((g) => (
      <section className="group" key={g.value} aria-labelledby={`per-${slugKey(g.value)}`} data-group="">
        <h3 id={`per-${slugKey(g.value)}`} className="group-title">
          {g.value} <span className="count">{g.rows.length}</span>
        </h3>
        <ul className="rows">{g.rows.map(row)}</ul>
      </section>
    ))
  ) : list.length ? (
    <ul className={kind === "report" ? "cards" : "rows"}>
      {list.map((r) => (kind === "report" ? <ReportCard key={r.path} r={r} ctx={ctx} /> : row(r)))}
    </ul>
  ) : (
    <Empty>None yet.</Empty>
  )
  return (
    <Layout
      ctx={ctx}
      title={k.plural}
      nav={kind === "investigation" ? "investigations" : kind === "workstream" ? "workstreams" : ""}
    >
      <Crumbs items={[{ href: `${ctx.rel}index.html`, label: "Home" }, { label: k.plural }]} />
      <header className="page-head">
        <h1>{k.plural}</h1>
        <p className="lede">{plural(list.length, k.label.toLowerCase())}</p>
      </header>
      {filterable ? (
        <section className="list" data-list="" aria-label={k.plural}>
          <ListBar
            list={list}
            plural={k.plural}
            refs={[...new Set(list.flatMap((r) => facts.get(r.path)?.refs ?? []))]}
          />
          {body}
          <div className="empty list-empty" hidden>
            <p>Nothing matches these filters.</p>
            <button type="button" className="chip" data-list-clear="">
              Clear filters
            </button>
          </div>
        </section>
      ) : (
        body
      )}
    </Layout>
  )
}

const STATUS_CHIPS: [string, string][] = [
  ["active", "Active"],
  ["open", "Open"],
  ["paused", "Paused"],
  ["done", "Done"],
  ["archived", "Archived"],
  ["all", "All"],
]

/** The list page's filter bar: search box, status chips, person, ticket and sort. Hidden until the script runs. */
function ListBar({ list, plural: label, refs }: { list: RecordEntry[]; plural: string; refs: string[] }) {
  const n = (status: string) =>
    status === "all"
      ? list.length
      : status === "active"
        ? list.filter((r) => r.status === "open" || r.status === "paused").length
        : list.filter((r) => r.status === status).length
  const names = [...new Set(list.flatMap(peopleOf))].toSorted((a, b) => a.localeCompare(b))
  const tickets = refs.toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
  const lower = label.toLowerCase()
  return (
    <div className="list-bar" hidden>
      <div className="list-search" role="search">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="m13 13 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <label className="visually-hidden" htmlFor="list-q">
          Search {lower}
        </label>
        <input
          id="list-q"
          type="search"
          data-list-q=""
          placeholder={`Search ${lower} and their sessions · @person is:paused`}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="list-controls">
        <div className="filters" role="group" aria-label="Status">
          {STATUS_CHIPS.map(([value, text]) => (
            <button
              key={value}
              type="button"
              className="chip"
              aria-pressed={value === "active" ? "true" : "false"}
              data-list-status={value}
            >
              {text} <span className="count">{n(value)}</span>
            </button>
          ))}
        </div>
        <div className="list-selects">
          {names.length ? (
            <>
              <label className="visually-hidden" htmlFor="list-by">
                Person
              </label>
              <select id="list-by" className="chip-select" data-list-by="">
                <option value="">Everyone</option>
                <option value="mine">Mine…</option>
                <option value="__me" hidden>
                  Change who I am…
                </option>
                <optgroup label="People">
                  {names.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </optgroup>
              </select>
              <label className="visually-hidden" htmlFor="list-me">
                Who are you?
              </label>
              <select id="list-me" className="chip-select chip-select-me" data-list-me="" hidden>
                <option value="">I am…</option>
                {names.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {tickets.length ? (
            <>
              <label className="visually-hidden" htmlFor="list-ref">
                Ticket
              </label>
              <select id="list-ref" className="chip-select" data-list-ref="">
                <option value="">Any ticket</option>
                {tickets.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <label className="visually-hidden" htmlFor="list-sort">
            Sort
          </label>
          <select id="list-sort" className="chip-select" data-list-sort="">
            <option value="activity">Last activity</option>
            <option value="newest">Newest</option>
            <option value="sessions">Most sessions</option>
          </select>
        </div>
      </div>
      <p className="list-count muted" aria-live="polite" hidden />
    </div>
  )
}

const slugKey = (v: string) => v.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")

export const SERIES_PAGE = 10

/** A dated series (digests, audits): the archive, newest first, ten to a page; page 0 is all on one page. */
export function SeriesIndexPage({
  kind,
  records,
  ctx,
  page,
  pages,
}: {
  kind: Kind
  records: RecordEntry[]
  ctx: PageContext
  /** 1-based page number; 0 means every entry on one page. */
  page: number
  pages: number
}) {
  const k = kindInfo(kind)
  const all = records.filter((r) => r.kind === kind).toSorted((a, b) => b.date.localeCompare(a.date))
  const rows = page === 0 ? all : all.slice((page - 1) * SERIES_PAGE, page * SERIES_PAGE)
  const href = (p: number) =>
    p === 1 ? `${ctx.rel}${k.folder}/index.html` : `${ctx.rel}${k.folder}/page-${p}.html`
  return (
    <Layout ctx={ctx} title={k.plural}>
      <Crumbs items={[{ href: `${ctx.rel}index.html`, label: "Home" }, { label: k.plural }]} />
      <header className="page-head">
        <h1>{k.plural}</h1>
        <p className="lede">{plural(all.length, k.label.toLowerCase())} · newest first</p>
      </header>
      {rows.length ? (
        <ul className="rows">
          {rows.map((r, i) => (
            <li className="row" data-kind={r.kind} data-author={r.author} key={r.path}>
              <div className="row-main">
                <div className="row-top">
                  <KindLabel kind={r.kind} />
                  {page === 1 && i === 0 ? <span className="pill pill-latest">latest</span> : null}
                  <PrivatePill record={r} />
                  <IssueChip r={r} ctx={ctx} />
                  <FacetChips r={r} keys={ctxKinds().find((x) => x.name === kind)?.facets ?? []} />
                </div>
                <a className="row-title" href={ctx.rel + recordHref(r)}>
                  {r.title}
                </a>
              </div>
              <div className="row-meta">
                <span className="row-when">
                  <time dateTime={r.date}>{formatDate(r.date)}</time>
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>None yet.</Empty>
      )}
      {pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {page === 0 ? (
            <a href={href(1)}>paged</a>
          ) : (
            <>
              {page > 1 ? <a href={href(page - 1)}>← newer</a> : <span />}
              <a href={`${ctx.rel}${k.folder}/all.html`}>all on one page</a>
              {page < pages ? <a href={href(page + 1)}>older →</a> : <span />}
            </>
          )}
        </nav>
      ) : null}
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- record

function SessionList({ r, ctx, current }: { r: RecordEntry; ctx: PageContext; current?: string }) {
  if (!r.sessions.length) return <p className="side-empty">No sessions yet.</p>
  return (
    <ol className="session-list">
      {r.sessions.map((s) => (
        <li key={s.name} className={s.name === current ? "is-current" : undefined}>
          <a
            href={`${ctx.rel}${r.path}/sessions/${s.name}.html`}
            aria-current={s.name === current ? "page" : undefined}
          >
            <span className="session-n">{String(s.number).padStart(2, "0")}</span>
            <span className="session-angle">{s.angle}</span>
          </a>
          <span className="session-meta">
            {s.author ? <span>{s.author}</span> : null}
            {s.date ? <time dateTime={s.date}>{formatDate(s.date, false)}</time> : null}
          </span>
        </li>
      ))}
    </ol>
  )
}

function EvidenceList({ r, ctx }: { r: RecordEntry; ctx: PageContext }) {
  if (!r.evidence.length) return <p className="side-empty">No evidence files.</p>
  return (
    <ul className="file-list">
      {r.evidence.map((e) => (
        <li key={e.rel}>
          {e.size > MAX_EVIDENCE ? (
            <span className="file-skipped" title="Over 5 MB: not published">
              {e.rel}
            </span>
          ) : (
            <a href={`${ctx.rel}${r.path}/evidence/${encodePath(evidencePage(r, e) ?? e.rel)}`}>{e.rel}</a>
          )}
          <span className="file-size">
            {e.size > MAX_EVIDENCE ? "over 5 MB, not published" : formatBytes(e.size)}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** A tracker chip (`issue:`/`jira:` front matter, `site.issue_url` config); no link when there is no tracker. */
/** Chips for a kind's `facets:` keys (config): short front-matter facts, one chip each. */
export function FacetChips({ r, keys }: { r: RecordEntry; keys: readonly string[] }) {
  if (!keys.length) return null
  const chips: { label: string; value: string }[] = []
  for (const key of keys) {
    const v = r.meta[key]
    if (v === undefined || v === null || v === "") continue
    const value = String(v).trim()
    if (!value) continue
    chips.push({ label: key, value })
  }
  if (!chips.length) return null
  return (
    <span className="chips">
      {chips.map((c) => (
        <span key={c.label} className="chip chip-facet" data-key={c.label}>
          {c.value.length <= 24 ? c.value : `${c.label}: ${c.value.slice(0, 24)}…`}
        </span>
      ))}
    </span>
  )
}

function IssueChip({ r, ctx }: { r: RecordEntry; ctx: PageContext }) {
  if (!r.issue) return null
  const href = ctx.config.issueUrl ? `${ctx.config.issueUrl}/${r.issue}` : ""
  return href ? (
    <a className="chip chip-issue" href={href}>
      {r.issue}
    </a>
  ) : (
    <span className="chip chip-issue">{r.issue}</span>
  )
}

/** Chips for a record's `links:` (and reverse links from other records), only ones this build publishes. */
function LinkChips({ r, all, ctx }: { r: RecordEntry; all: RecordEntry[]; ctx: PageContext }) {
  const found = (ref: string) => all.find((x) => x.path === ref)
  const forward = r.links.map((ref) => ({ ref, target: found(ref) }))
  const reverse = all.filter((x) => x.path !== r.path && x.links.includes(r.path))
  const chips = [
    ...forward.filter((x) => x.target).map((x) => x.target as RecordEntry),
    ...reverse.filter((x) => !r.links.includes(x.path)),
  ]
  if (!chips.length) return null
  return (
    <span className="chips">
      {chips.map((t) => (
        <a key={t.path} className="chip chip-link" href={ctx.rel + recordHref(t)} data-kind={t.kind}>
          {t.title}
        </a>
      ))}
    </span>
  )
}

function RelatedLink({ r, all, ctx }: { r: RecordEntry; all: RecordEntry[]; ctx: PageContext }) {
  if (!r.related) return null
  const target = all.find((x) => x.path === r.related)
  return (
    <span>
      For {target ? <a href={ctx.rel + recordHref(target)}>{target.title}</a> : <code>{r.related}</code>}
    </span>
  )
}

function RecordFacts({ r, all, ctx }: { r: RecordEntry; all: RecordEntry[]; ctx: PageContext }) {
  const quiet =
    r.kind !== "report" && r.status === "open" && daysSince(r.lastActivity, ctx.now) >= ctx.config.dormantDays
  const coAuthors = r.authors.filter((a) => a !== r.author)
  return (
    <p className="facts">
      <span>
        Opened{" "}
        {r.authors.length ? (
          <>
            by <Author name={r.authors[0] as string} rel={ctx.rel} />
            {coAuthors.length ? (
              <>
                {" "}
                with <Author name={coAuthors[0] as string} rel={ctx.rel} />
                {coAuthors.length > 1 ? ` and ${coAuthors.length - 1} more` : null}
              </>
            ) : null}{" "}
          </>
        ) : null}
        {r.date ? (
          <>
            on <time dateTime={r.date}>{formatDate(r.date)}</time>
          </>
        ) : null}
      </span>
      {r.lastActivity && r.lastActivity !== r.date ? (
        <span>
          Last activity <When date={r.lastActivity} now={ctx.now} />
        </span>
      ) : null}
      {r.sessions.length ? <span>{plural(r.sessions.length, "session")}</span> : null}
      {quiet ? <span className="chip chip-quiet">quiet</span> : null}
      <IssueChip r={r} ctx={ctx} />
      <FacetChips r={r} keys={extraSpec(r.kind)?.facets ?? []} />
      <LinkChips r={r} all={all} ctx={ctx} />
      <RelatedLink r={r} all={all} ctx={ctx} />
    </p>
  )
}

export function DocPage({ r, d, html, ctx }: { r: RecordEntry; d: Doc; html: string; ctx: PageContext }) {
  const k = kindInfo(r.kind)
  return (
    <Layout ctx={ctx} title={`${d.title} · ${r.title}`}>
      <Crumbs
        items={[
          { href: `${ctx.rel}index.html`, label: "Home" },
          { href: `${ctx.rel}${k.folder}/index.html`, label: k.plural },
          { href: `${ctx.rel}${r.path}/index.html`, label: r.title },
          { label: d.title },
        ]}
      />
      <header className="record-head">
        <p className="record-kicker">
          <KindLabel kind={r.kind} />
          <span className="kind">Document</span>
          <PrivatePill record={r} />
        </p>
        <h1>{d.title}</h1>
        <p className="facts">
          <span>
            Part of <a href={`${ctx.rel}${r.path}/index.html`}>{r.title}</a>
            {r.date ? (
              <>
                {" "}
                · <time dateTime={r.date}>{formatDate(r.date)}</time>
              </>
            ) : null}
          </span>
        </p>
      </header>
      <Html as="article" className="prose record-body" html={html} />
    </Layout>
  )
}

export function EvidencePage({
  r,
  e,
  title,
  html,
  ctx,
}: {
  r: RecordEntry
  e: Evidence
  title: string
  html: string
  ctx: PageContext
}) {
  const k = kindInfo(r.kind)
  const name = e.rel.split("/").at(-1) ?? e.rel
  const raw = `${ctx.rel}${r.path}/evidence/${encodePath(e.rel)}`
  return (
    <Layout ctx={ctx} title={`${title} · ${r.title}`}>
      <Crumbs
        items={[
          { href: `${ctx.rel}index.html`, label: "Home" },
          { href: `${ctx.rel}${k.folder}/index.html`, label: k.plural },
          { href: `${ctx.rel}${r.path}/index.html`, label: r.title },
          { label: name },
        ]}
      />
      <header className="record-head">
        <p className="record-kicker">
          <KindLabel kind={r.kind} />
          <span className="kind">Evidence</span>
          <PrivatePill record={r} />
        </p>
        <h1>{title}</h1>
        <p className="facts">
          <span>
            Part of <a href={`${ctx.rel}${r.path}/index.html`}>{r.title}</a>
          </span>
          <span>
            <code>evidence/{e.rel}</code> · <a href={raw}>Raw Markdown</a> · {formatBytes(e.size)}
          </span>
        </p>
      </header>
      <Html as="article" className="prose record-body" html={html} />
    </Layout>
  )
}

export function RecordPage({
  r,
  all,
  html,
  ctx,
}: {
  r: RecordEntry
  all: RecordEntry[]
  html: string
  ctx: PageContext
}) {
  const k = kindInfo(r.kind)
  return (
    <Layout ctx={ctx} title={r.title} description={r.summary}>
      <Crumbs
        items={[
          { href: `${ctx.rel}index.html`, label: "Home" },
          { href: `${ctx.rel}${k.folder}/index.html`, label: k.plural },
          { label: r.title },
        ]}
      />
      <header className="record-head">
        <p className="record-kicker">
          <KindLabel kind={r.kind} />
          <StatusPill status={r.status} />
          <PrivatePill record={r} />
        </p>
        <h1>{r.title}</h1>
        {r.summary && r.summary !== r.title ? <p className="dek">{r.summary}</p> : null}
        <RecordFacts r={r} all={all} ctx={ctx} />
      </header>
      {r.error ? <p className="error-note">This record's front matter has a problem: {r.error}</p> : null}
      <div className="record-grid">
        <Html as="article" className="prose record-body" html={html} />
        <aside className="record-side" aria-label="Documents, sessions and evidence">
          {r.docs.length ? (
            <section>
              <h2>
                Documents <span className="count">{r.docs.length}</span>
              </h2>
              <ul className="side-list">
                {r.docs.map((d) => (
                  <li key={d.rel}>
                    <a href={`${ctx.rel}${r.path}/${d.name}.html`}>{d.title}</a>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.next ? (
            <section className="side-next">
              <h2>Next</h2>
              <p>{r.next}</p>
            </section>
          ) : null}
          <section>
            <h2>
              Sessions <span className="count">{r.sessions.length}</span>
            </h2>
            <SessionList r={r} ctx={ctx} />
          </section>
          <section>
            <h2>
              Evidence <span className="count">{r.evidence.length}</span>
            </h2>
            <EvidenceList r={r} ctx={ctx} />
          </section>
        </aside>
      </div>
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- report

export function ReportPage(props: {
  r: RecordEntry
  all: RecordEntry[]
  header: string
  body: string
  css: string
  script: string | null
  standalone: boolean
  error?: string
  ctx: PageContext
}) {
  const { r, ctx } = props
  return (
    <Layout
      ctx={ctx}
      title={r.title}
      description={r.summary}
      bodyClass="is-report"
      head={
        // oxlint-disable-next-line react/no-danger -- the report's own style.css
        props.css ? <style dangerouslySetInnerHTML={{ __html: props.css }} /> : null
      }
      scripts={props.script ? [props.script] : []}
    >
      <div className="wh-report">
        <Crumbs
          items={[
            { href: `${ctx.rel}index.html`, label: "Home" },
            { href: `${ctx.rel}reports/index.html`, label: "Reports" },
            ...(familyOf(r)
              ? [
                  {
                    href: `${ctx.rel}reports/${familyOf(r)?.folder}/index.html`,
                    label: familyOf(r)?.plural ?? "",
                  },
                ]
              : []),
            { label: r.title },
          ]}
        />
        {r.share ? null : (
          <p className="report-flags">
            <PrivatePill record={r} />
          </p>
        )}
        <Html html={props.header} />
        {props.error ? (
          <div className="error-note">
            <p>
              <strong>This report did not build.</strong>
            </p>
            <pre>{props.error}</pre>
          </div>
        ) : (
          <Html className="prose wh-report-body" html={props.body} />
        )}
        <footer className="report-about">
          <h2>About this report</h2>
          <div className="report-about-grid">
            <div>
              <RecordFacts r={r} all={props.all} ctx={ctx} />
              {props.standalone ? (
                <p>
                  <a href={`${ctx.rel}${r.path}/report.html`}>Open as a single file</a>{" "}
                  <span className="muted">— works offline, prints well, can be sent as an attachment.</span>
                </p>
              ) : null}
            </div>
            {r.sessions.length ? (
              <section>
                <h3>Sessions</h3>
                <SessionList r={r} ctx={ctx} />
              </section>
            ) : null}
            {r.evidence.length ? (
              <section>
                <h3>Evidence</h3>
                <EvidenceList r={r} ctx={ctx} />
              </section>
            ) : null}
          </div>
        </footer>
      </div>
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- session

export function SessionPage({
  r,
  s,
  html,
  ctx,
}: {
  r: RecordEntry
  s: Session
  html: string
  ctx: PageContext
}) {
  const k = kindInfo(r.kind)
  const i = r.sessions.indexOf(s)
  const prev = r.sessions[i - 1]
  const next = r.sessions[i + 1]
  const href = (x: Session) => `${ctx.rel}${r.path}/sessions/${x.name}.html`
  return (
    <Layout ctx={ctx} title={`${s.title} · ${r.title}`}>
      <Crumbs
        items={[
          { href: `${ctx.rel}index.html`, label: "Home" },
          { href: `${ctx.rel}${k.folder}/index.html`, label: k.plural },
          { href: ctx.rel + recordHref(r), label: r.title },
          { label: `Session ${String(s.number).padStart(2, "0")}` },
        ]}
      />
      <header className="record-head">
        <p className="record-kicker">
          <span className="kind">
            Session {s.number} of {r.sessions.length}
          </span>
          <PrivatePill record={r} />
        </p>
        <h1>{s.angle ? s.angle.charAt(0).toUpperCase() + s.angle.slice(1) : s.title}</h1>
        <p className="facts">
          <span>
            {s.author ? (
              <>
                By <Author name={s.author} rel={ctx.rel} />{" "}
              </>
            ) : null}
            {s.date ? (
              <>
                on <time dateTime={s.date}>{formatDate(s.date)}</time>
              </>
            ) : null}
          </span>
          <span>
            In <a href={ctx.rel + recordHref(r)}>{r.title}</a>
          </span>
        </p>
      </header>
      <div className="record-grid">
        <Html as="article" className="prose record-body" html={html} />
        <aside className="record-side" aria-label="Other sessions">
          <section>
            <h2>
              Sessions <span className="count">{r.sessions.length}</span>
            </h2>
            <SessionList r={r} ctx={ctx} current={s.name} />
          </section>
        </aside>
      </div>
      <nav className="pager" aria-label="Sessions">
        {prev ? (
          <a className="pager-prev" href={href(prev)}>
            <span className="pager-label">Previous</span>
            <span>
              {String(prev.number).padStart(2, "0")} · {prev.angle}
            </span>
          </a>
        ) : (
          <span />
        )}
        {next ? (
          <a className="pager-next" href={href(next)}>
            <span className="pager-label">Next</span>
            <span>
              {String(next.number).padStart(2, "0")} · {next.angle}
            </span>
          </a>
        ) : null}
      </nav>
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- people

export interface Person {
  name: string
  records: RecordEntry[]
  sessions: { r: RecordEntry; s: Session }[]
  last: string
}

export function people(records: RecordEntry[]): Person[] {
  const map = new Map<string, Person>()
  const get = (name: string) => {
    let p = map.get(name)
    if (!p) {
      p = { name, records: [], sessions: [], last: "" }
      map.set(name, p)
    }
    return p
  }
  for (const r of records) {
    for (const name of r.authors.length ? r.authors : [r.author].filter(Boolean)) {
      const p = get(name)
      p.records.push(r)
      if (r.date > p.last) p.last = r.date
    }
    for (const s of r.sessions) {
      if (!s.author) continue
      const p = get(s.author)
      p.sessions.push({ r, s })
      if (s.date > p.last) p.last = s.date
    }
  }
  return [...map.values()].toSorted((a, b) => b.last.localeCompare(a.last) || a.name.localeCompare(b.name))
}

export function PeoplePage({ list, ctx }: { list: Person[]; ctx: PageContext }) {
  return (
    <Layout ctx={ctx} title="People" nav="people">
      <header className="page-head">
        <h1>People</h1>
        <p className="lede">Who opened records and wrote sessions, most recently active first.</p>
      </header>
      {list.length ? (
        <ul className="people">
          {list.map((p) => {
            const open = p.records.filter((r) => r.status === "open").length
            return (
              <li key={p.name} className="person-card">
                <Avatar name={p.name} size="lg" />
                <div>
                  <a className="person-name" href={ctx.rel + personHref(p.name)}>
                    {p.name}
                  </a>
                  <p className="person-stats">
                    {plural(p.records.length, "record")} · {plural(p.sessions.length, "session")}
                    {open ? ` · ${open} open` : ""}
                  </p>
                  <p className="person-last">
                    <When date={p.last} now={ctx.now} prefix="active " />
                  </p>
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <Empty>Nobody yet.</Empty>
      )}
    </Layout>
  )
}

export function PersonPage({ p, ctx }: { p: Person; ctx: PageContext }) {
  const sessions = p.sessions.toSorted((a, b) => b.s.date.localeCompare(a.s.date)).slice(0, 30)
  return (
    <Layout ctx={ctx} title={p.name} nav="people">
      <Crumbs items={[{ href: `${ctx.rel}people/index.html`, label: "People" }, { label: p.name }]} />
      <header className="person-head">
        <Avatar name={p.name} size="lg" />
        <div>
          <h1>{p.name}</h1>
          <p className="facts">
            {plural(p.records.length, "record")} · {plural(p.sessions.length, "session")} ·{" "}
            <When date={p.last} now={ctx.now} prefix="active " />
          </p>
        </div>
      </header>
      <div className="person-grid">
        <section className="section" aria-labelledby="p-records">
          <div className="section-head">
            <h2 id="p-records">Records</h2>
          </div>
          {p.records.length ? (
            <ul className="rows">
              {p.records.toSorted(byActivity).map((r) => (
                <RecordRow key={r.path} r={r} ctx={ctx} showNext={false} />
              ))}
            </ul>
          ) : (
            <Empty>None opened.</Empty>
          )}
        </section>
        <section className="section" aria-labelledby="p-sessions">
          <div className="section-head">
            <h2 id="p-sessions">Recent sessions</h2>
          </div>
          {sessions.length ? (
            <ul className="feed">
              {sessions.map(({ r, s }) => (
                <li key={`${r.path}/${s.name}`}>
                  <a href={`${ctx.rel}${r.path}/sessions/${s.name}.html`}>{s.angle}</a>
                  <span className="feed-meta">
                    {r.title} · <time dateTime={s.date}>{formatDate(s.date, false)}</time>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>None written.</Empty>
          )}
        </section>
      </div>
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- activity

interface Happening {
  date: string
  r: RecordEntry
  s?: Session
}

export function activity(records: RecordEntry[]): Happening[] {
  const out: Happening[] = []
  for (const r of records) {
    if (r.date) out.push({ date: r.date, r })
    for (const s of r.sessions)
      if (s.date && (s.number > 1 || s.date !== r.date)) out.push({ date: s.date, r, s })
  }
  return out.toSorted((a, b) => b.date.localeCompare(a.date) || (b.s?.number ?? 0) - (a.s?.number ?? 0))
}

function weekday(date: string): string {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-GB", { weekday: "long" })
}

export function ActivityPage({ records, ctx }: { records: RecordEntry[]; ctx: PageContext }) {
  const all = activity(records)
  const recent = all.filter((h) => daysSince(h.date, ctx.now) <= 30)
  const days = [...new Set(recent.map((h) => h.date))]
  const in7 = recent.filter((h) => daysSince(h.date, ctx.now) <= 7).length
  return (
    <Layout ctx={ctx} title="Activity" nav="activity">
      <header className="page-head page-head-row">
        <div>
          <h1>Activity</h1>
          <p className="lede">
            <span data-range-summary="">
              {plural(recent.length, "change")} in the last 30 days, {in7} in the last 7.
            </span>
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Range" hidden>
          <button type="button" aria-pressed="true" data-range="7">
            7 days
          </button>
          <button type="button" aria-pressed="false" data-range="30">
            30 days
          </button>
        </div>
      </header>
      {days.length ? (
        <div className="days">
          {days.map((d) => {
            const age = daysSince(d, ctx.now)
            return (
              <section key={d} className="day" data-age={age} aria-label={formatDate(d)}>
                <h2 className="day-title">
                  <span>
                    {age === 0
                      ? "Today"
                      : age === 1
                        ? "Yesterday"
                        : age < 7
                          ? weekday(d)
                          : formatDate(d, false)}
                  </span>
                  <time dateTime={d}>{age < 7 ? formatDate(d) : weekday(d)}</time>
                </h2>
                <ul className="feed">
                  {recent
                    .filter((h) => h.date === d)
                    .map((h) => (
                      <li key={`${h.r.path}/${h.s?.name ?? ""}`} className={h.s ? "is-session" : "is-opened"}>
                        <span className="feed-what">
                          {h.s ? `Session ${String(h.s.number).padStart(2, "0")}` : "Opened"}
                        </span>
                        <span className="feed-body">
                          {h.s ? (
                            <a href={`${ctx.rel}${h.r.path}/sessions/${h.s.name}.html`}>{h.s.angle}</a>
                          ) : (
                            <a href={ctx.rel + recordHref(h.r)}>{h.r.title}</a>
                          )}
                          <span className="feed-meta">
                            {h.s ? (
                              <>
                                <a className="muted-link" href={ctx.rel + recordHref(h.r)}>
                                  {h.r.title}
                                </a>{" "}
                                ·{" "}
                              </>
                            ) : (
                              <>
                                {familyOf(h.r)?.label ?? kindInfo(h.r.kind).label}
                                {h.r.author ? " · " : ""}
                              </>
                            )}
                            {(h.s ? h.s.author : h.r.author) || ""}
                          </span>
                        </span>
                      </li>
                    ))}
                </ul>
              </section>
            )
          })}
          <p className="empty range-empty" hidden>
            Nothing in the last 7 days.
          </p>
        </div>
      ) : (
        <Empty>
          Nothing in the last 30 days.
          {all[0] ? (
            <>
              {" "}
              The latest change was on {formatDate(all[0].date)}:{" "}
              <a href={ctx.rel + recordHref(all[0].r)}>{all[0].r.title}</a>.
            </>
          ) : null}
        </Empty>
      )}
    </Layout>
  )
}

// ---------------------------------------------------------------------------------------------------- search, 404

export function SearchPage({ records, ctx }: { records: RecordEntry[]; ctx: PageContext }) {
  return (
    <Layout ctx={ctx} title="Search" nav="search">
      <header className="page-head">
        <h1>Search</h1>
      </header>
      <form className="search-form" role="search" action="index.html" hidden>
        <label className="visually-hidden" htmlFor="q">
          Search records
        </label>
        <input
          id="q"
          name="q"
          type="search"
          placeholder="Titles, summaries, sessions… @person · is:open · type:report · after:2026-11-01"
          autoComplete="off"
        />
      </form>
      <p className="search-status muted" aria-live="polite" />
      <ol className="results" id="search-results" />
      <noscript>
        <p className="muted">Search needs JavaScript. Every record:</p>
      </noscript>
      <ul className="rows search-fallback">
        {records.toSorted(byActivity).map((r) => (
          <RecordRow key={r.path} r={r} ctx={ctx} showNext={false} />
        ))}
      </ul>
    </Layout>
  )
}

export function NotFoundPage({ ctx }: { ctx: PageContext }) {
  return (
    <Layout ctx={ctx} title="Not found">
      <section className="not-found">
        <p className="kind">404</p>
        <h1>This page is not here</h1>
        <p className="lede">
          It may have moved, or the record is not shared. Try{" "}
          <a href={`${ctx.rel}search/index.html`}>search</a> or go <a href={`${ctx.rel}index.html`}>home</a>.
        </p>
      </section>
    </Layout>
  )
}
