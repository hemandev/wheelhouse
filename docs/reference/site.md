# Site

A static website of the ops repo's shared records: what is open, what changed, who worked on what, every
record, session and report as a page, and search. It is built from `records/` by `site/` (Bun + React, its own
dependencies in `site/package.json`) and publishes to GitHub Pages or any static host.

```sh
cd site && bun install     # once, for the site's own dependencies
```

## Commands

Exit codes: 0 ok, 1 failed, 2 usage error. `wh site` installs `site/`'s dependencies from its lockfile on first
use (and again when `site/bun.lock` changes), then runs `bun site/src/cli.ts` with `--root` set to the ops
repo; the deploy workflow calls that directly.

| Command                                                     | Does                                                                                                                                           |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `wh site build [--out <dir>] [--private] [--base /prefix/]` | build the site into `<dir>` (default `.cache/site`)                                                                                            |
| `wh site serve [--port 4321] [--private]`                   | build into `.cache/site-preview`, serve it on `http://localhost:<port>/`, rebuild when `records/` or the config changes, and reload open pages |
| `wh site setup --host github-pages\|static`                 | write the GitHub Pages workflow, or print how to publish anywhere                                                                              |

`build`:

- `--private` includes every record, shared or not, and marks each page "Private preview". For a local look
  only; never publish it.
- `--base /prefix/` is the URL path the site is served under (`/<repo>/` on GitHub Pages). Only `404.html`
  needs it, because a host serves that page at whatever path was asked for; every other link is relative.
- It refuses to write into a folder that is not empty and is not an earlier site build (it leaves a
  `.wheelhouse-site` file in its output to tell).
- It prints one line (`built N pages for N records, N private left out, N evidence files → <dir>`), a
  `warning:` line for each evidence file left out or front matter problem, and an `error:` line for each report
  that did not build. Any error exits 1; the rest of the site is still written, with the error shown on that
  report's page.

## What is published

| Included                                                                    | Left out                                         |
| --------------------------------------------------------------------------- | ------------------------------------------------ |
| records with `share: true`, or no `share` key                               | records with `share: false` (unless `--private`) |
| their main file, every session, and their evidence files                    | evidence files over 5 MB (listed, not copied)    |
| reports, built inside the site's pages, and their single-file `report.html` | `signals/`, anything outside `records/`          |

Nothing from a left-out record appears anywhere: not its pages, not the search index, not the people or
activity pages. The search index holds only text the site already publishes: each record's main file, sessions,
documents and Markdown evidence notes (`evidence/**/*.md` under 5 MB, which are published as files anyway). A link from a shared record to a private one leads to the 404 page.

## Pages

The top bar links Home, Investigations, Workstreams, Reports, Activity and People, and opens search.

| Page       | Path                                                                         | Shows                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home       | `index.html`                                                                 | the newest report of each report family; open work grouped as active, paused, looks finished, quiet (no session for `records.dormant_after_days`); other reports; recently closed. Filters by kind and person |
| Reports    | `reports/index.html`, `reports/<family>/`                                    | a section per report family ([reports.md](reports.md#report-families)), then the other reports; each family's own index, paged or grouped |
| Kind index | `investigations/`, `workstreams/`, `reports/`, and any `site.kinds:` folders | every record of that kind, with a [filter bar](#filtering-a-list); a `series:` kind as a paged archive, a `per:` kind grouped                                        |
| Record     | `<kind>/<dir>/index.html`                                                    | the main file; next step; documents; sessions as a timeline with author and date; evidence                                                                           |
| Document   | `<kind>/<dir>/<name>.html`                                                   | a top-level Markdown file of a record (`baseline.md`, a design note): its own page, listed under Documents                                                           |
| Report     | `reports/<dir>/index.html`                                                   | the report itself, then its sessions, evidence and a link to `report.html`                                                                                           |
| Session    | `<kind>/<dir>/sessions/<file>.html`                                          | the session, the record's other sessions, previous and next                                                                                                          |
| People     | `people/index.html`, `people/<name>.html`                                    | each author's records and recent sessions                                                                                                                            |
| Activity   | `activity/index.html`                                                        | records opened and sessions written in the last 7 or 30 days, by day                                                                                                 |
| Search     | `search/index.html`                                                          | titles, summaries and text of every page; also Cmd/Ctrl+K or `/` from any page                                                                                       |
| 404        | `404.html`                                                                   | links home and to search                                                                                                                                             |

Links between Markdown files become links between pages (`sessions/02-x.md` → `sessions/02-x.html`,
`../../workstreams/<dir>/plan.md` → that record's page, `baseline.md` → its own page). A record's older link
shapes keep working: the build also writes `<dir>/investigation.html` and `<dir>/plan.html` stubs that redirect
to the record's page, for links already sitting in a tracker, chat or older record.

The record page shows what the front matter says: everyone under `authors:` (with the first named "opened by"),
the tracker key (`issue:` or the older `jira:`) as a chip linking `site.issue_url`, the records it is linked to
(`links:` or a workstream's `investigations:` — both directions, and never one the build leaves out), and a
quiet chip when the record has gone quiet. `links:` values are `folder/date-slug` (a `records/` prefix, a
trailing slash or a main-file name are all stripped). Every link is relative, so the output works under
any path, on any static host, or opened from disk (`file://`). Pages are rendered on the server and read fine
without JavaScript; one small script adds search, filters and the light/dark toggle (the reader's choice is
remembered; otherwise the system setting is followed).

## Configuration

`site:` in `config.yaml`, with `config.local.yaml` layered on top:

| Key                          | Default                                    | Meaning                                                                                                                                                    |
| ---------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site.title`                 | `name` in `ops.yaml`, else the folder name | the site's name, in the header and page titles                                                                                                             |
| `site.description`           | a generic line                             | the line under the title on the home page                                                                                                                  |
| `site.repo_url`              | none                                       | when set, the footer links "View source" to it                                                                                                             |
| `site.issue_url`             | none                                       | the tracker a record's `issue:` (or `jira:`) key links to, e.g. `https://acme.atlassian.net/browse`; the chip is plain text without it                     |
| `site.not_concluded`         | none                                       | this ops repo's wording of "no conclusion yet": lines in a Conclusion that start with one of these never count as finished (template text is always known) |
| `records.dormant_after_days` | `14`                                       | when an open record counts as quiet on the home page and carries a quiet chip                                                                              |

## Filtering a list

The Investigations and Workstreams pages (and every other non-series kind index) list every record, most recent
activity first; that list is what a reader without JavaScript sees. The script adds a filter bar above it:

| Control       | Does                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| search box    | the [search](#search) below, over these records only: a row stays when the record matches, with the session (or note) that matched and a highlighted line from it. Empty: no search, only the filters |
| status chips  | **Active** (open and paused; the default), Open, Paused, Done, Archived, All; each with how many records it would show     |
| person        | Everyone, or one person: a record's author or anyone who wrote one of its sessions. **Mine** is a name the reader picks once; the browser remembers it (`localStorage`, `wh-me`) |
| ticket        | records about one tracker key: its `issue:` (or `jira:`) key, and keys in its main file whose project some record names in `issue:`. Shown only when there are any |
| sort          | last activity (the default), newest (opened), most sessions                                                                  |

"N of M" says how many are shown; when nothing matches, a line says so with a **Clear filters** button. A grouped
(`per:`) index keeps its groups and hides the empty ones.

The state is in the address, so a filtered list can be bookmarked or sent: `?q=` the search, `status=`
(`active`, `open`, `paused`, `done`, `archived`, `all`), `by=` a person's name or `mine`, `ref=` a tracker key,
`sort=` (`activity`, `newest`, `sessions`). Defaults are left out (`investigations/index.html` is the Active
list); an unknown value falls back to the default. `by=mine` means each reader's own name.

## Search

The palette (Cmd/Ctrl+K or `/`), the search page and a list page's search box take the same query and run the
same engine ([MiniSearch](https://github.com/lucaong/minisearch), bundled into the site's script). It searches
each record's title, refs, summary, next step and main file, and every session, document and Markdown evidence
note of it, with headings, code blocks and tables of more than eight rows left out and each part cut at 20 KB.
Matches roll up to their record: a result is the record, with the part that matched best ("Session 02 · check
the mount · 3 sessions match"), a highlighted line from it, and a link to that session's page (or the note).

- A title or ref counts most, then the next step and summary, then a session's angle or a document's title, then
  the main file, then sessions and notes.
- Every word must be found somewhere in the record (in its title, one session, another note: not all in one).
- A word matches as a prefix (`promot` finds `promotion`) and with typos: one edit in a word of four to seven
  characters, two in a longer one; none in a word with a digit or shorter than four. Diacritics fold.
- A tracker key or pull-request ref (`OPS-41`, `client#53383`) matches whole, in the front matter or the text.

| Operator                                    | Effect                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `@person`                                   | records that person opened, co-authored, or wrote a session in        |
| `is:open` (or `paused`, `done`, `archived`) | only that status (`status:` also works)                                |
| `type:report`                               | only that kind, by name or label (`type:investigation`, `type:digest`; `kind:` also works). `type:session` searches sessions only |
| `after:2026-11-01`, `before:2026-10-01`     | only matches dated in the range (a session by its date, the record by its last activity) |

Operators can stand alone: `@sam is:open` lists Sam's open records, newest first.

The index is its own file, `assets/search-index.js` (a script rather than JSON so it loads from `file://` too),
fetched on the first search: when the palette opens, the search page loads, or a list's search box gets focus.
Pages do not carry it. For orientation, 78 records with about 160 sessions make an index of about 1.8 MB
(550 KB compressed), and the browser builds the engine from it in about a tenth of a second.

## Raw HTML in Markdown

HTML in record Markdown passes through to the page (`<details>`, a table with attributes), rendered by the
same pipeline as the Markdown around it. It is this ops repo's own content, published under the same rules.

## Your own kinds

The three kinds are fixed; an ops repo can add its own under `site.kinds:` — a folder under `records/` with its
own main file, rendered as its own section of the site. Digests and dependency audits fit this way:

```yaml
site:
  kinds:
    - name: digest
      folder: digests
      main: digest.md
      label: Digest
      plural: Digests
      series: true # dated entries: an archive, newest first, ten to a page ("all on one page" too)
      facets: [on_call] # front-matter keys shown as chips on rows and pages
    - name: audit
      folder: audits
      main: audit.md
      label: Audit
      plural: Audits
      per: repo # the index groups by this front-matter key
      facets: [severity]
```

| Field             | Meaning                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | the kind, letters and dashes; also the folder's records show under `data-kind`                                                                                             |
| `folder`, `main`  | where its records live, and their main file                                                                                                                                |
| `label`, `plural` | shown in the index title and on rows                                                                                                                                       |
| `series`          | dated entries: the kind index is an archive paged newest-first (`index.html`, `page-2.html`, `all.html`), the newest marked "latest"; the home page shows the newest three |
| `facets`          | front-matter keys rendered as chips (`on_call: sam` shows a `sam` chip)                                                                                                    |
| `per`             | the kind index groups records by this front-matter key                                                                                                                     |

Entries are subject to everything else here: `share: false` stays off the site, sessions and evidence are
rendered the same way, and search covers them. The folder is not a kind until it is declared: without a spec,
`records/digests/` is ignored.

## Deploying

### GitHub Pages

```sh
wh site setup --host github-pages
```

writes `records/.github/workflows/wheelhouse-site.yml`. It lives on the `records` branch because a push to
`records` must trigger it, and GitHub runs a workflow file from the branch that was pushed. On each push to
`records` (or by hand from the Actions tab) a `scan` job re-runs the kernel scan on the pushed records — a
credential or a never-mention term that slipped through blocks the deploy — and a `build` job checks out the
default branch (for `site/`) and `records`, runs `bun install --frozen-lockfile` in `site/`, builds with the
base path GitHub Pages reports, and deploys with `actions/deploy-pages`. Permissions: `contents: read`,
`pages: write`, `id-token: write`. A team wanting more (a leak scanner of its own) edits the workflow on the
records branch: it is seeded, then theirs.

Then, once:

1. Commit the workflow in `records/` and push the `records` branch.
2. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Settings → Environments → `github-pages` → Deployment branches and tags: add `records` (by default only the
   default branch may deploy to Pages).

### Any static host

```sh
wh site build --out .cache/site --base /<path>/
```

and upload the folder (Netlify, Cloudflare Pages, S3, nginx, an intranet share). `setup --host static` prints
the same.

## Privacy

The site is exactly as private as where it is hosted. **A GitHub Pages site is public on the internet**, even
for a private repository, unless the organisation is on GitHub Enterprise Cloud and the site's visibility is set
to private. If shared records must stay internal, publish to a host with access control (an intranet server,
a provider with SSO), or don't publish and use `serve` locally. Either way only records with `share: true` are
included, and `share` is the user's decision.
