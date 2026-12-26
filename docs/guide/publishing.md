# Publishing records

Your shared records can be a website: what is open, what changed this week, every record and report as a page,
with search through every session and filters on each list (a filtered list's address can be bookmarked or
shared). Search, and the index it loads, cover only what the site publishes. This guide takes you from a local
preview to a published site. The reference is
[reference/site.md](../reference/site.md).

## 1. Look at it locally

```sh
wh site serve
```

Open the address it prints. The page rebuilds and reloads when a record changes. Only shared records are
shown; to see everything, including records with `share: false`, add `--private` (that build is marked
"Private preview" on every page and is never for publishing).

## 2. Decide what is shared

A record is published unless its front matter says `share: false`. New records and reports start private in
team mode and shared in solo mode (`records.share_new`); `wh record share <slug>` shares one.
Read what you are about to publish; the site has no access control of its own.

## 3a. Publish to GitHub Pages

```sh
wh site setup --host github-pages
```

This writes a workflow into `records/.github/workflows/`. Then:

1. Publish it: the next `wh record push` (or the automatic one after a turn) takes it to the remote.
2. On GitHub: Settings → Pages → Source: **GitHub Actions**.
3. Settings → Environments → `github-pages`: allow the `records` branch to deploy.

From then on every push to `records` rebuilds the site. **A GitHub Pages site is public**, even from a private
repository, unless your organisation has GitHub Enterprise Cloud and sets the site to private.

## 3b. Publish anywhere else

```sh
wh site build --out .cache/site --base /ops/
```

Upload `.cache/site` to any static host: a web server, an object store, an intranet share. Links are relative,
so it works under any path; `--base` is the path it is served under (it fixes the links on the 404 page). Put
it behind your host's access control if the records are internal.

## Reports

Reports are pages written for a reader. Ask the agent to "make a report of X"; the `report` skill takes it from
the question to a checked, self-contained `report.html` you can send, and once shared it appears on the site
too. Reference: [reference/reports.md](../reference/reports.md).
