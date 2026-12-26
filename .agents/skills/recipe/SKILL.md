---
name: recipe
description: Set up a scheduled recipe - what it does, when it runs, a dry run before it may ever fire alone, and the one optional timer. Use for "schedule X", "run Y every morning", "set up a recipe", "automate this daily", "what could I schedule", or when the user asks what a recipe is or why one is not firing. Not for running one by hand (`wh recipe run`) or for one-off unattended runs.
---

# recipe

A recipe is a record that runs itself: the fourth kind. Each run is a session, and `state.yaml` remembers
what previous runs found, so a run reports what is _new_. Nothing fires alone until its test still matches.

## 1. What to schedule

If the user did not name one, suggest from what this repo actually has — at most three, each with why:

- **The daily sweep** (the built-in): `wh recipe new housekeeping --from housekeeping` — fetch repos, move
  finished worktrees to the trash, close or archive where the config opts in. Every repo wants this one.
- **A morning brief** when there are records or signals worth rounding up ("what changed since yesterday").
- **A check** anything recurring complains about ("poke stalled promotions every hour", "alert triage").

Otherwise ask two questions and write the answers into the recipe: what outcome, and posted where. A recipe
that would _post_ somewhere needs this repo's own connector skill; the run itself lands its summary in the
record and on stdout — posting is the connector's job, after this repo has one.

## 2. Create it

```sh
wh recipe new <slug> --title "..." --schedule "weekdays 09:00" [--command "..."]
```

Schedules are `daily HH:MM`, `weekdays HH:MM`, `every 30m|2h`, or `manual` (never fires alone). The harness is
one headless turn — `opencode` (default), `codex`, `claude`, or `--command "a shell line"` when no model is needed. Then
write the `## Prompt` section of `recipe.md`: what the run should look at, and what "new" means here. Keep it
short; the run already sees the state's `seen` list and `last_summary`.

When most runs would find nothing (an hourly check, a job for on-call days only), add a `gate:` to its front
matter: a cheap shell line run first. Exit 3 skips the run quietly and the recipe stays due; exit 0 runs it with
the gate's stdout in the prompt (`docs/reference/recipes.md`, Gates). A tool the run uses to post should read
`WHEELHOUSE_RECIPE_MODE`: under `test` it records what it would send and sends nothing.

## 3. The dry run — always

```sh
wh recipe test <slug>
```

Runs it now, with you watching, and pins the fingerprint: the recipe text, the kernel, the harness. Show the
user the run's output and the session it wrote. Nothing is scheduled until this passes and the recipe is
unchanged since. Any later edit means a new test — that is the rule that keeps an unattended run safe.

## 4. Turn it on

```sh
wh recipe enable <slug>
```

Tell the user when it will next fire (its schedule, and that a missed minute is skipped by default:
`if_missed: run` in `recipe.md` forgives). Offer the timer **once**, only if there is no bot backend doing the
clock: `wh recipe install` writes one content-free entry that checks `wh recipe due` every 5 minutes — from a
sandboxed session, `--print` hands over the one command for their own terminal. Say it is optional: a bot
backend (or any cron calling `wh recipe run`) is the better clock for anything punctual.

## 5. Check on it

`wh recipe health` — each recipe's schedule, last run and what is wrong. A failed run files a signal, so the
improve loop sees sick recipes too. `wh recipe disable <slug>` turns one off on this machine without touching
the shared record; the record's own `status: paused` pauses it everywhere.

**Never** loosen this recipe's gates, disable the fingerprint rule, or schedule an untested recipe: an
unattended run is a session nobody watches, and the rules are the only eyes it has.
