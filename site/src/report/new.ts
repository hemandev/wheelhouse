// `report new`: a report folder with report.mdx (private by default), session 01 and evidence/. The body is a few
// prompts for thinking about the chosen form, not sections to fill in.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { KINDS } from "../records.ts"
import { localDate, slugify } from "../util.ts"
import { FORMS, ReportError } from "./build.tsx"
import { opsReports, opsRoot } from "./ops.ts"

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/

const SKELETONS: Record<string, { imports: string; body: string }> = {
  memo: {
    imports: "Callout",
    body: `{/* One reader, one question. Lead with the answer and what you need from them; the rest is why. */}

The answer in two or three sentences.

## Why

{/* The two or three reasons that carry it, each with its evidence. */}

## What happens next
`,
  },
  decision: {
    imports: "Callout",
    body: `{/* The decision in one sentence, then what it rests on, written so someone who disagrees can see exactly
where. Compare options on the same axes; say what it costs and what would change your mind. */}

**Decision:** …

## The question

## Options

## Why this one

## What would make us revisit it
`,
  },
  narrative: {
    imports: "Timeline",
    body: `{/* What happened, and what it means. Start with the outcome; tell it in order; end with what is different
now. A <Timeline> carries the order; the prose carries the meaning. */}

What happened, in a paragraph.

## How it unfolded

## What changes now
`,
  },
  explainer: {
    imports: "Figure, Callout",
    body: `{/* Who reads this, what do they already know, and what should they be able to do afterwards? Give the one
idea first, then a concrete example before the general rule. A diagram where there is structure. */}

The idea in one sentence.

## An example

## How it works

## Where it gets tricky
`,
  },
  census: {
    imports: "Chart, Table, fmt",
    body: `{/* What was counted, over what, from where. Headline number first, then the breakdown that matters, then
the outliers. Every number comes from data.ts, with a ctx.eq check for each one the prose states. */}

The headline number, and what it means.

## Breakdown

## Outliers

## How this was counted
`,
  },
  "before-after": {
    imports: "Chart, Columns, fmt",
    body: `{/* What changed, the before and the after measured the same way, and how sure you are the change caused
the difference. */}

The change and its effect, in two sentences.

## Before and after

## Why we think the change did it

## What we did not measure
`,
  },
  design: {
    imports: "Figure, Callout",
    body: `{/* Context (what exists, what hurts), the proposal in a paragraph and one diagram, options considered,
risks and how we would notice them, and the plan. A reader should be able to object to something specific. */}

The proposal in a paragraph.

## Context

## Proposal

## Options considered

## Risks

## Plan
`,
  },
  itinerary: {
    imports: "Timeline, Columns",
    body: `{/* Where, when, who. Day by day with times; bookings in one table; what to bring as a checklist; contacts
and fallbacks. It will be printed and read on a phone. */}

Dates, place, people, in a line.

## Day 1

## Bookings

## Bring
`,
  },
  free: {
    imports: "Figure",
    body: `{/* Write the question this page answers at the top. The form follows from the question. */}

`,
  },
}

export interface NewReportOptions {
  title: string
  form: string
  record?: string
  author?: string
  now?: Date
}

async function gitUser(root: string): Promise<string> {
  try {
    const p = Bun.spawn(["git", "-C", root, "config", "user.name"], { stdout: "pipe", stderr: "ignore" })
    const out = (await new Response(p.stdout).text()).trim()
    await p.exited
    if (out) return out
  } catch {
    // No git.
  }
  return process.env.USER ?? process.env.USERNAME ?? "me"
}

const yamlString = (s: string) => JSON.stringify(s)

export async function newReport(
  root: string,
  slug: string,
  opts: NewReportOptions,
): Promise<{ dir: string; files: string[] }> {
  if (!SLUG.test(slug))
    throw new ReportError("slug: 3-64 characters, lowercase letters, digits and dashes; say what it is about")
  const families = opsReports(opsRoot(root) ?? root).forms
  const family = families.find((f) => f.name === opts.form)
  if (!(opts.form in FORMS) && !family)
    throw new ReportError(
      `--form must be one of ${[...Object.keys(FORMS), ...families.map((f) => f.name)].join(", ")}`,
    )
  if (!opts.title.trim()) throw new ReportError("--title is required")
  const records = join(root, "records")
  if (!existsSync(records)) throw new ReportError(`no records/ folder in ${root}`)
  for (const k of KINDS) {
    const dir = join(records, k.folder)
    if (!existsSync(dir)) continue
    const today = `${localDate(opts.now)}-${slug}`
    // A series (a daily digest) repeats its slug on purpose, one folder per date; any other report's slug is unique.
    const clash = readdirSync(dir).find(
      (n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, "") === slug && (!family?.series || n === today),
    )
    if (clash) throw new ReportError(`a record with slug ${slug} exists: ${k.folder}/${clash}`)
  }
  if (opts.record && !existsSync(join(records, opts.record)))
    throw new ReportError(`--record ${opts.record}: no such record folder under records/`)
  const date = localDate(opts.now)
  const author = opts.author ?? (await gitUser(root))
  const dir = join(records, "reports", `${date}-${slug}`)
  const sk = SKELETONS[opts.form] ?? SKELETONS.free
  const front = [
    "---",
    `title: ${yamlString(opts.title.trim())}`,
    "status: open",
    `date: ${date}`,
    `author: ${yamlString(author)}`,
    `summary: ${yamlString(opts.title.trim())}`,
    "share: false",
    `form: ${opts.form}`,
    ...(opts.record ? [`record: ${opts.record}`] : []),
    "---",
  ].join("\n")
  const mdx = `${front}\n\nimport { ${sk?.imports} } from "@wheelhouse/report"\n\n${sk?.body}`
  const session = `---
session: 1
angle: start
date: ${date}
author: ${yamlString(author)}
---

# Session 01: start

## Asked

(The ask, verbatim. Who reads it, what it is for, what it rests on, where it goes.)

## Checked and found

## Hand-off

Next:

Only on this machine:
`
  mkdirSync(join(dir, "sessions"), { recursive: true })
  mkdirSync(join(dir, "evidence"), { recursive: true })
  const files = [
    join(dir, "report.mdx"),
    join(dir, "sessions", `01-${slugify(author)}-start.md`),
    join(dir, "evidence", ".gitkeep"),
  ]
  writeFileSync(files[0] ?? "", mdx)
  writeFileSync(files[1] ?? "", session)
  writeFileSync(files[2] ?? "", "")
  return { dir, files }
}
