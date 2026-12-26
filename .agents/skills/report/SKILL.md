---
name: report
description: Report - a page written for one reader (an analysis, design, decision, explainer, itinerary), built from MDX into one self-contained HTML file and a page on the site. Use when asked to make a report, page or write-up of something, to turn existing material into one, or to rebuild or extend an existing report. Not for the running notes of an investigation or workstream.
---

# report

A report answers one question for one reader. **The question decides the form**; shared code is only a style
layer and a few primitives. Four words carry this skill:

- **the ask**: the user's request, quoted word for word. Every step is checked against it.
- **headline**: the answer, or the one thing the reader must take away, as one sentence.
- **claim**: the sentence a figure proves, written as its caption. A figure earns its place by its claim.
- **lede**: the opening paragraph, which carries the headline and what the reader should do with it.

Commands are `wh report ...` (`bun src/cli.ts report ...` without the shim); `<slug>` is the report's slug.

## 1. Brief

Continuing an existing report (rebuild it, add to it): read its `report.mdx` and latest session, say in one
line which report you are continuing, add a session to it, and go to the step the request needs.

A new report: write the brief to the user, before anything else:

- **the ask**, quoted;
- who reads it, and what they already know;
- the decision or action it serves;
- what it rests on: evidence, data, sources, records;
- where it goes: a file to send, the site, or both.

Ask the user for any of these you cannot fill from the conversation.

**Done when** all five are written down, the ask in quotation marks. (They go into session 01 in step 4.)

## 2. Choose the form

Match the question to a form. [references/forms.md](references/forms.md) gives each one's shape and the test
it must pass; read the entry for the form you pick.

| Form         | The question                                                                        |
| ------------ | ----------------------------------------------------------------------------------- |
| memo         | "What should I know or do about X?" for one reader, short                           |
| decision     | "Which option, and why?"                                                            |
| narrative    | "What happened?", in order, and what it means now                                   |
| explainer    | "How does X work?" for someone who must use or change it                            |
| census       | "How many, how much, where?", counted from data                                     |
| before-after | "Did the change work?", measured the same way twice                                 |
| design       | "How should we build X?"                                                            |
| itinerary    | "Where are we when, and what is booked?"                                            |
| free         | anything else (a runbook, a postmortem, a comparison): the question goes at the top |

**Done when** you have told the user the form and, in one line, why the question calls for it.

## 3. Outline, approved by the user

Show the user:

- the **headline**;
- the sections in order, one idea each, each heading stating its idea;
- every figure with its **claim**;
- every number the prose will state, with the evidence and calculation it comes from.

Read the ask again beside the outline; the outline answers that question, in the reader's terms. Then wait.

**Done when** the user has said yes to this outline. Their changes mean a revised outline and another yes.

## 4. Build

```sh
wh report new <slug> --title "<headline>" --form <form> [--record <record slug>]
```

It creates `records/reports/<date>-<slug>/` with `report.mdx`, session 01 and `evidence/`. Say in one line
whether it is private (team mode: yes) and that "share it" publishes it.
The body holds a few prompts for the form; replace all of them with the report.

1. Copy the brief from step 1 into the `Asked` section of session 01.
2. Put the evidence in `evidence/`: data files, notes, and the scripts that produced them.
3. When the prose states numbers, write `data.ts`: it reads the evidence and returns `data`, with a `ctx.eq`
   or `ctx.near` check for every number the prose states.
4. Write `report.mdx`: the lede, then the outline's sections. Use a primitive where it carries the content
   (`Figure`, `Chart`, `Diagram` or a ` ```mermaid ` fence, `Callout`, `Columns`, `Timeline`, `Table`)
   and plain Markdown everywhere else.
5. When the content has a shape no primitive fits, write a component for it in the report's `components/`
   and style it in the report's `style.css`.
6. Build and check:

```sh
wh report build <slug>
wh report build <slug> --check
```

MDX, primitives, `data.ts` and checks: [references/authoring.md](references/authoring.md). Worked examples of
three shapes in [examples/](examples/): `backup-growth` (census with checked data), `alert-relay-design`
(design with diagrams and its own component), `lisbon-weekend` (itinerary that prints).

**Done when** `--check` exits 0, every number in the prose renders from `data` with a check behind it, and
every figure's caption is its claim.

## 5. Critique

```sh
wh report shot <slug> --dark
```

It prints the paths of full-page screenshots at desktop and phone width, light and dark. Look at each one.
Then dispatch a fresh subagent with only the ask (quoted) and the screenshot paths, and have it answer:

1. What does a reader take away from the first screen, and does that answer the ask?
2. Which figure, section or sentence could go without the reader losing anything?
3. What does the reader need that is missing?
4. What would the reader still ask after reading it?

Revise, rebuild and shoot again. Record in the session file what changed and why.

**Done when** a critique round finds that the first screen answers the ask, and each item it raised is either
fixed or noted in the session file with the reason it stays.

## 6. Hand over

Give the user the screenshot paths and the path of `report.html` (it opens in any browser, works offline, and
can be sent as an attachment). The user decides what the report concludes, whether its `status` is `done`, and
whether `share: true` puts it on the published site; set those when they say so.

**Done when** the user has the paths and the session file ends in a Hand-off (Next, and Only on this machine).

## Throughout

- **Plain words** for a reader who was not there; spell out every acronym once.
- **Shared only when the user says so** in team mode (new reports start `share: false` there). Records hold
  only what is safe to keep: credentials, customer names
  and personal details stay out; raw data with personal details goes in `scratch/`, its script in `evidence/`.
