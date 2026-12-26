# Recipes

A recipe is a scheduled job with a memory: the fourth record kind. Each run is a session on the record, and
`state.yaml` carries what previous runs already found, so a run reports what is _new_, not everything again.

```
records/recipes/<date>-<slug>/
  recipe.md     what it does, and the Prompt section every run is told
  state.yaml    the memory: last_run, last_summary, seen (capped)
  sessions/     one tiny file per run: what changed
```

```text
wh recipe new <slug> --title "..." --schedule "weekdays 09:00" [--command "..."] [--harness opencode|claude|codex] [--model M]
wh recipe run <slug> [--force]
wh recipe test <slug> [--force]
wh recipe due [--json]
wh recipe list [--json]
wh recipe health [<slug>] [--json]
```

| Command          | Does                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `new`            | creates the record (kind `recipe`) with the schedule and the harness; write the Prompt section, then test it                |
| `run`            | one run now, with you watching: the prompt plus the memory, unattended rules, a session file, the state's mechanical fields |
| `test`           | the same, but nothing persists — the memory is kept, the session is marked test — and the recipe's fingerprint is pinned    |
| `due`            | one check: run every due recipe (the timer's whole job; tested recipes only)                                                |
| `list`, `health` | the recipes with their schedule, last run and what is wrong with any of them                                                |

**A scheduled run only fires a tested recipe.** The fingerprint pins the recipe text, the kernel version and
how it runs; any change to one of those re-requests a test (`run` by hand still works — you are there).
**The harness** is one headless turn: `opencode`, `codex` or `claude` with the prompt, or `command:` — a shell line
that gets the prompt on stdin, for recipes that need no model at all. A run is killed past `max_minutes`
(default 30). A failed run files a signal, so a sick recipe shows up in triage.

The front matter a recipe carries:

| Key                             | Meaning                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `schedule`                      | `manual` (default: never due), `daily HH:MM`, `weekdays HH:MM`, `every 30m`, `every 2h`                     |
| `gate`                          | a shell line run before each run: exit 0 runs, 3 skips quietly, anything else fails ([Gates](#gates))        |
| `max_minutes`                   | a run is killed past this (default 30)                                                                      |
| `share: false`                  | the recipe and its memory never leave this machine                                                          |
| `harness` / `command` / `model` | how it runs: `opencode` (the default when there is no `command:`), `claude`, `codex` (runs `codex exec --sandbox workspace-write`), or a shell line (`command:` alone means `harness: command`); `model` is passed as `--model` to the selected harness, and left out when unset |
| `if_missed: run`                | fire late the same day when the machine was off at its minute; the default `skip` keeps quiet after an hour |

A daily or weekday recipe runs once a day: a run (or a failed one) on that day makes it not due until the next.

## Gates

A gate is a cheap check before a run pays for a model: "am I on call this week?", "is there anything new
since the last run?". It runs from the ops repo root with the run's environment ([below](#what-a-run-sees)),
killed after 60 s.

```yaml
gate: bun scripts/recipes/on-call-gate.ts
```

| Gate exits | The run                                                                                                                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`        | goes ahead; the gate's stdout (up to 4,000 characters) is added to the prompt under `## From the gate`, so the gate can hand the run what it found                                                                                                                       |
| `3`        | is skipped quietly: no session, no signal, `state.yaml` untouched, so the recipe stays due and an hourly one tries again next hour. The gate's first output line is kept as the reason (`.cache/recipes/<slug>/last-skip.json`); `list` and `health` show `last skipped: <reason> at <time>` |
| other      | fails, like a harness failure: a session with the exit, `last_exit`, a signal, the gate's output; the harness never starts                                                                                                                                              |

`wh recipe run <slug>` by hand honours the gate; `--force` skips it. `wh recipe test` runs it too and reports a
skip without failing; the test pins the fingerprint only when the gate passed (or with `--force`, which tests the
run without it). The gate is part of the recipe text, so changing it asks for a new test.

## What a run sees

The gate and the run (the harness or the `command:`) get, besides your own environment:

- `WHEELHOUSE_ROOT`: the ops repo.
- `WHEELHOUSE_UNATTENDED=1`: nobody is there to confirm, so every guard rail that would ask refuses.
- `WHEELHOUSE_RECIPE`: the recipe's slug.
- `WHEELHOUSE_RECIPE_MODE`: `run`, or `test` under `wh recipe test`. A test must not reach anyone: tools that
  post (chat, tickets) should record what they would send and send nothing when it is `test`.
- `WHEELHOUSE_RECIPE_RUN_ID`: one id per run (`20261123T093000Z-1a2b3c4d`), the same for its gate and its job:
  a key for what a tool records for this run.

The prompt also carries the latest lines of the [run log](#the-run-log) and how to add one.

## Enabled, disabled, and different per machine

The record is the shared definition; this machine's config (usually `config.local.yaml`) can disagree:

```yaml
recipes:
  housekeeping:
    schedule: daily 07:30 # the same job at a different time here
    enabled: false # off on this machine, the record untouched
```

`wh recipe enable|disable <slug>` writes that key — and `wh ui` does the same from the Records pane (`E` on
a recipe toggles it here, `R` runs it now). The record's own `status: paused` pauses it everywhere.

## The built-in: housekeeping

`wh recipe new housekeeping --from housekeeping` creates the daily sweep as a starting point — the same job,
unedited: `wh sync` (`every 24h`, its own command, no model needed), which fetches the repos, moves finished
worktrees to the trash and closes or archives records only where the config opts in. It exists only as a
record after you create it, and — like every recipe — never fires until you have run
`wh recipe test housekeeping` once. Change anything in it; a change just means a new test.

## The run log

`runs.md`, beside `recipe.md`, is the recipe's memory across runs in one line each, newest last:

```text
- 2026-12-14 06:01 · noise · 60% of shared chat turns failed · staging only, resolved in 40 min · https://...
```

When (UTC), a tag (`ok`, `nothing`, `noise`, `known`, `real`, `failed`), what it was about (the key: an alert's
title, or `run`), what was found, and a link. A run adds one line per thing it checked with
`wh recipe log <slug> --tag ... --key "..." "<summary>"`; the runner adds the run's summary when it added none. A
test run adds nothing. Before it starts, a run reads `wh recipe context <slug> --grep "<the alert's title>"`: how
often that came up in 30 and 7 days, with what tags, and the latest runs. Numbers are ignored when searching, so
the same alert with other values matches. The runner puts the latest lines in a run's prompt, and the brief of a
session with `WHEELHOUSE_RECIPE` set (a recipe run, or a bot's recipe turn that sets it) starts with the context.

## The clock

wheelhouse's clock is the local timer. A bot that runs recipes of its own may schedule them in its own backend;
that clock is the bot's, and does not go through `wh recipe due`.

- **The local timer**: one content-free entry per machine — a launchd interval on
  macOS, a systemd user timer on Linux, a schtasks entry on Windows — whose only job is `wh recipe due`
  every 5 minutes. The check reads a few YAML files and exits: a fraction of a second, nothing resident. The run
  lock and once a day mean two machines with a timer never double-fire.

`wh recipe install [--print]` writes it once; doctor warns when recipes are scheduled but no timer exists,
and `--print` (automatic inside a sandboxed session) hands you the one command for your own terminal.
Nothing is ever registered per recipe: recipes come and go as files, the timer never changes.

Rules that keep recipes quiet:

- A recipe is never matched as "the record this prompt continues", and tidy never offers to park or archive
  one.
- The site renders recipes with their own index, home section and their runs, out of the box.
- Sessions stay tiny: what changed, and what it would post. Raw output belongs in `.cache/recipes/<slug>/`, not
  in the record.
