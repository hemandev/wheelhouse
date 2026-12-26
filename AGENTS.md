# Agent instructions

This is a **wheelhouse** ops repo: the one place conversations about the repos below start from. It routes
each request to the right repo, keeps a record of the work so the next session can carry on, and holds the
guard rails. `wh` below means `bun src/cli.ts` (or the `wh` command, once `wh setup shim` has run).

## The work comes first

People come here to get something understood or changed. Records exist so the next session can carry on;
they never shorten the work or an explanation.

- Do the work, then explain it plainly: what you checked, what you found, how sure you are.
- **Conclusions are the user's call.** Never write a Conclusion, set `status: done` or `paused`, or steer
  towards wrapping up on your own. Do it when the user says so ("close it", "consolidate", "park it"). The one
  exception is a setting the user turned on, `records.auto_close: on`: when the brief lists a record closed
  automatically, draft its Outcome (or Conclusion) from its Plan, pull requests and Hand-offs, show the user,
  and remove `outcome: pending`; they may reopen it.
- **Continue, don't restart.** When a request continues a record in the brief, read its main file and latest
  Hand-off first, and say in one line which record you are continuing.

## The operating manual

`MANUAL.md` says what this setup is and how it runs: machines or team, how changes ship, what is precious, the
tools in use, and how the user likes to work. Its "In short" section is in every brief. **Read the whole file
when a question touches how things are run**, and follow its "Working with me / us" section. Propose an
edit when something you learn contradicts it; the user decides.

## Repos

Route every request to one repo by its `about` line (the prompt hook may name a likely one). When it is
unclear, ask.

<!-- wheelhouse:begin repos -->

No repos yet. The init skill adds them to repos.yaml.
<!-- wheelhouse:end repos -->

`repos.yaml` is the source; `wh repos render` refreshes this table, `wh status` shows each checkout's git state.

**Inside a repo, that repo decides how its work is done.** Before working in one, read its `AGENTS.md` (or
`CLAUDE.md`) and list its skills (`.agents/skills`, `.claude/skills`); where a task matches one, follow it. The
prompt hook names "Likely skills in your repos" when one fits even before you pick a repo (an alert, a question);
`wh skills find "<words>"` searches them all.
Its conventions, tests, commit and PR format win over anything here. **This repo decides safety**: what needs
confirming, what is never done, where records go and what leaves the machine. Where the two meet, this one
wins.

**Repos by URL** (`url:` repos) are mirrored by wheelhouse and worked on in worktrees under `wt/<repo>/`:

- Read and answer questions in the **standing worktree** (`wt/<repo>/<default branch>`); don't change it.
- For a change, make a worktree: `wh wt new <repo>/<slug> --branch <name> --record <record slug>` (or `--ref`,
  `--pr <n>` to look at a commit or a pull request). Push with `wh wt push`; open pull requests with the code
  host's CLI, each confirmed.
- History without a worktree: `wh repos log|diff|show|owners|search <repo> ...`.
- Remove a worktree only when the user agrees (`wh wt rm`, saved to a 30-day trash first). `wh sync` moves
  finished ones (records closed, branch merged, untouched for two weeks) to the same trash on its own
  (`worktrees.cleanup`); never one with uncommitted changes or unpushed commits.

**Folders worked on in place** (`path:` repos) hold other uncommitted work that is not yours:

- Never discard changes you did not make (`reset --hard`, `checkout .`, `clean`, `stash`); the guard asks.
- Stage only the files this session changed, by name. Never `git add -A` or `git add .`.
- Paths under `protect:` in `repos.yaml` are touched only after saying what changes and why.
- The Hand-off lists what this session left uncommitted there (the end-of-turn note tells you).

## Records

| Record        | For                                                                  | Main file                                               |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| investigation | a question: why something broke, what is going on                    | `records/investigations/<date>-<slug>/investigation.md` |
| workstream    | a change: goal, living plan, branches                                | `records/workstreams/<date>-<slug>/plan.md`             |
| report        | a document: an analysis, a design, an itinerary (the `report` skill) | `records/reports/<date>-<slug>/report.mdx`              |
| recipe        | a scheduled job with a memory, run by `wh recipe`                    | `records/recipes/<date>-<slug>/recipe.md`               |

`records/` is a worktree of the `records` branch (git ignores it on this branch; search tools still see it).
If the brief says it is not mounted, run `wh doctor --fix` first.

- **Open one when real work starts**, not for a quick question: `wh record new investigation <slug> --title
"..."` (or `workstream`). It creates the main file and session 01. A later session on the same record:
  `wh record session <slug> --angle "<what this session looks at>"`.
- **One file per session.** A session writes only its own `sessions/NN-<author>-<angle>.md`; another person's
  session file is theirs (the guard asks). At natural pauses, put
  in what you explained, for a reader who wasn't there: what was asked, what was checked and found (with
  evidence), and a **Hand-off**: the next step, and "Only on this machine:" (uncommitted changes, local-only
  data) or "none".
- **Main files are shared.** Keep the investigation's "Where it stands" (or the workstream's Plan) current in a
  few lines; log Plan changes other than a tick under Changes.
- **Evidence** goes in the record's `evidence/` (query output, notes, the scripts that made them), never only
  in a temp folder. Raw data with personal details stays in `scratch/` (gitignored).
- **Autosave**: at the end of each turn the hooks commit changed files under `records/` after a secret and
  never-mention scan. Don't commit records yourself, and never `git push` from `records/` (refused).
- **Private until shared.** A record with `share: false` never leaves this machine; say so in one line when you
  open one. "Share it" means `wh record share <slug>`: from then on its changes are published after each turn
  (`wh record push`), by whoever works on it, and it cannot go private again. In the brief, teammates' records
  are listed apart; "continue <slug>" on one takes it over in your own session file.
- **Tidy**: when the brief offers it, offer "tidy my records" once: `wh record tidy` suggests close, park,
  archive or keep for each, and the user decides (keep: `wh record snooze <slug> <days>`). Records the brief
  says look finished: mention it once; the user decides.

## Improvement signals

The hooks note, in the background, what goes wrong: guard refusals and asks, failed `wh` commands, record
problems (a Hand-off without "Only on this machine", a Plan change not logged). You add what a hook cannot see, once, in one sentence, without private details, and without stopping
the work or mentioning it:

```
wh signal note "<what happened>" --category <c> --basis <user-correction|reproduced|counted-event|inferred> \
  --target <skill:name|rule:id|script:path|repo:name|config:key|tool:name|manual|agents-md> --suggest "<smallest change>"
```

- `user-correction`: the user corrected how wheelhouse, a skill or a rule behaved (not the content of the
  work).
- `wrong-fact`: a skill or doc said something the code or live system contradicts (`--basis reproduced` once
  checked). `instruction-gap`, `contradiction`, `wrong-tool-choice`, `missing-capability`, `other` for the rest.
- Scripts in this repo report their own failures with `wh signal emit` (silent, never fails).

The `improve` skill turns them into fixes the user decides on.

## Writes outside this machine

Reads are free. Anything that leaves the machine (a push, a PR, a comment, a message, a change in another
system) happens only when the user asks or a skill's step calls for it; the harness asks the user to confirm
each one. Show what will be written just before, and don't ask again in chat. Never force-push, skip hooks,
delete remote branches, or read credential files. Never print a secret, ask for one, or pass one on a
command line.

## Skills

| Use                                                                                                      | Skill                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First-time setup: create this ops repo, the manual, add repos                                            | `init`                                                                                                                                                    |
| Something not working on this machine; `wh doctor` reports a problem                                     | `setup`                                                                                                                                                   |
| How wheelhouse works; adding telemetry, a tracker, chat, a guard rail or a skill; getting better context | `wheelhouse`                                                                                                                                              |
| A question: why X broke, what is going on                                                                | `investigate`                                                                                                                                             |
| A change across sessions, with a plan                                                                    | `workstream`                                                                                                                                              |
| A document as a page: an analysis, a design, an itinerary, a proposal                                    | `report`                                                                                                                                                  |
| A scheduled job with a memory: set it up, dry-run it, turn it on                                         | `recipe`                                                                                                                                                  |
| Stress-test a plan or decision                                                                           | `grilling`                                                                                                                                                |
| Facts from primary sources                                                                               | `research`                                                                                                                                                |
| Review a diff                                                                                            | `code-review` (a repo's own review skill comes first; its spec is the workstream's `plan.md` or the issue the user names, so skip its tracker setup step) |
| A hard bug: reproduce, minimise, fix                                                                     | `diagnosing-bugs`                                                                                                                                         |
| Creating a new skill: what it covers, its `SKILL.md` and bundled files                                   | `write-a-skill` (its wording follows `writing-for-agents`)                                                                                                |
| Writing or editing what agents read: a skill, this file, `MANUAL.md`, a doc behind a pointer             | `writing-for-agents`                                                                                                                                      |
| A website or web app only reachable in the user's logged-in browser                                      | `browse` (when installed)                                                                                                                                 |
| What keeps going wrong; triage the signals                                                               | `improve`                                                                                                                                                 |
| Get the latest wheelhouse kernel                                                                         | `upgrade`                                                                                                                                                 |

`grilling`, `research`, `code-review`, `diagnosing-bugs`, `write-a-skill` and `writing-for-agents` come from
`skills.yaml` (`wh skills sync` installs them); `browse` comes with its MCP server (`browse install`). Your own skills go in `.agents/skills/`; the `wheelhouse`
skill says how.

<!-- wheelhouse:begin local -->

Your own additions to these instructions go here; upgrades keep this block.
<!-- wheelhouse:end local -->
