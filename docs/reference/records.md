# Records

A record is the written trail of real work, kept so the next session (yours or someone else's) can carry on.
A quick question needs none.

| Kind          | For                                                                          | Main file                                                    |
| ------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| investigation | a question: why something broke, what is going on                            | `investigation.md`: Context, Where it stands, Conclusion     |
| workstream    | a change: goal, living plan, branches                                        | `plan.md`: Goal, Plan, Changes, Repos and branches           |
| report        | a document: an analysis, a design, an itinerary ([reports.md](reports.md))   | `report.mdx`, built into `report.html`                       |
| recipe        | a scheduled job with a memory: each run is a session, `state.yaml` remembers | `recipe.md`: What it does, Prompt ([recipes.md](recipes.md)) |

A recipe is never matched as "the record this prompt continues", and tidy never offers to park or archive one.

## Where records live

Records live on their own branch, `records`, which shares no history with the default branch and is mounted at
`records/` as a git worktree ([decision 0011](../decisions/0011-records-branch-and-sharing.md)). The default
branch's `.gitignore` keeps `/records/` out of it; `.ignore` (and the seeded Zed settings) keep it visible to
search tools and editors. `ops.yaml` says `records: branch`.

- `wh ops new` creates the branch and mounts it. A fresh clone of an ops repo mounts it with `wh doctor --fix`
  (or `wh record mount`), from `origin/records` when the remote has it.
- An ops repo from 0.3 or before keeps its records on the default branch until `wh record migrate` moves
  them, with their history (`git subtree split`, else one commit), and mounts them. Doctor suggests it.
- **A records branch of another name.** An ops repo that already keeps its records on an orphan branch under
  another name (`reports`, say) sets `records.branch: reports` in `config.yaml`. The folder is still `records/`;
  `wh record mount` mounts that branch there, and when it is already checked out in another worktree
  (`reports/`) moves that worktree to `records/` (`git worktree move`), keeping everything in it. Publishing,
  the git hooks and the site's deploy workflow follow the name.

## Layout

```text
records/
├── investigations/
│   └── 2026-11-14-disk-full/
│       ├── investigation.md
│       ├── sessions/
│       │   ├── 01-start.md
│       │   └── 02-check-log-rotation.md
│       └── evidence/            query output, logs, notes, and the scripts that made them
├── workstreams/
│   └── 2026-11-15-move-backups-to-nas/
│       ├── plan.md
│       ├── sessions/
│       └── evidence/
├── reports/
│   └── 2026-11-16-backup-costs/
│       ├── report.mdx           the source; report.html is the built, self-contained page
│       ├── sessions/
│       └── evidence/
├── signals/                     improvement signals, when signals.sink is records (signals.md)
└── README.md                    what this branch is (written when the branch is created)
```

The folder name is the creation date (local time) and the slug. A slug is 3-64 characters: lowercase letters,
digits and dashes, starting and ending with a letter or digit. It describes the symptom or the goal, not a
guess at the cause, and is unique across all records. Session files are `NN-<author>-<angle>.md`: `NN` is one
more than the highest number so far (at most 99), `<author>` the handle of whoever runs the session, and the
angle lowercased with dashes, up to 40 characters. Two people starting a session on the same record at once
write different files. Files named `NN-<angle>.md` (0.3 and before) still count.

Your **handle** is `me.handle` from `config.local.yaml`, else your `git config user.name` as lowercase letters,
digits and dashes ("Sam Doe" → `sam-doe`).

## Front matter

Main file:

```yaml
---
title: Disk fills up overnight
status: open
date: 2026-11-14
author: sam
summary: The root disk hits 100% around 03:00
share: false
---
```

| Key                  | Meaning                                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`              | shown in the brief and lists                                                                                                                                                                                                                                              |
| `status`             | `open`, `paused`, `done` or `archived`                                                                                                                                                                                                                                    |
| `date`               | creation date                                                                                                                                                                                                                                                             |
| `author`             | the creator's handle                                                                                                                                                                                                                                                      |
| `summary`            | one line; the `--summary` given, else the title. Matched against prompts, with the title and folder name                                                                                                                                                                  |
| `share`              | `false`: private, never leaves this machine. `true` (or missing, for older records): published by `wh record push` ([below](#sharing))                                                                                                                                    |
| `ticket`             | optional: the tracker key (`wh record new --ticket OPS-12`); shown before the title, and `records.ticket_done` checks it. `jira:` and `issue:` are read the same way; on the site, the key is a chip linking `site.issue_url`                                             |
| `links`              | optional: records this one builds on or belongs with, as `investigations/<folder>` (`--link <slug>`, repeatable). A workstream's `investigations:` is read the same way. An investigation linked from a done workstream looks finished; the site shows the link both ways |
| `authors`            | optional: everyone who worked it, `authors: [sam, alex]`; `author:` stays the first named. Counted with the session authors; the site lists all, on pages and People                                                                                                      |
| `archived`, `closed` | written with a status change that has a reason (`--note`): `YYYY-MM-DD: why`                                                                                                                                                                                              |
| `outcome`            | `pending` on a record closed automatically, until its Outcome or Conclusion is written ([below](#looks-finished-and-automatic-changes))                                                                                                                                   |
| `reopened`           | the date a new session reopened an archived or automatically closed record                                                                                                                                                                                                |

Session file:

```yaml
---
session: 2
angle: check log rotation
date: 2026-11-16
author: sam
---
```

A record's last activity is the newest `date` among the main file and its sessions.

## Statuses

| Status     | Meaning                                                                             | Shown in the brief                                                      |
| ---------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `open`     | being worked on                                                                     | yes, while active; on the quiet line after `records.dormant_after_days` |
| `paused`   | parked, waiting on something                                                        | yes, marked `[paused]`                                                  |
| `done`     | closed, with a Conclusion (investigation) or a summary of what shipped (workstream) | no                                                                      |
| `archived` | went quiet without a conclusion                                                     | no                                                                      |

Status changes are the user's call: `wh record status <slug> <status> [--summary "..."] [--note "why"]` when
they say "close it", "consolidate", "park it" or "archive it". The agent never changes a status on its own. The
two exceptions are settings the user turns on: `records.auto_close: on` and `records.archive_after_days`
([below](#looks-finished-and-automatic-changes)). A new session (`wh record session`) on an archived record, or on one
closed automatically, reopens it.

## Templates

`wh record new` writes the main file and session 01; `wh record session` writes each later session (and, for a
workstream's session 02, `baseline.md`).

| Main file          | Sections                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `investigation.md` | Context, Where it stands, Conclusion, Follow-ups                                                                                                                                                              |
| `plan.md`          | Goal (**Ask**, **Why**, **Done means**), Plan (a checklist), Changes (`YYYY-MM-DD · session NN · what changed · why`), Repos and branches (Repo, Worktree or folder, Branch, PR, Status), Outcome, Follow-ups |

An investigation's session:

```markdown
# Session 02: check log rotation

## Asked

## Checked and found

## Hand-off

Next:

Only on this machine:
```

A workstream's session has **Asked**, **Done**, **Checked**, **Pushed / PR** and the **Hand-off**.

- **Asked**: what the user wanted from this session.
- **Checked and found** (investigation): what was checked, what was found, how sure, each finding linked to its
  evidence (a file in `evidence/`, or `path:line` at a named commit).
- **Done**, **Checked**, **Pushed / PR** (workstream): each change with its evidence, what the repo's own checks
  said, and what was pushed or opened.
- **Hand-off**: `Next:` the next step, and `Only on this machine:` uncommitted changes, unpushed branches,
  local-only data, or `none`.

The `investigate` and `workstream` skills carry the steps: opening and continuing, evidence, explaining, push and
pull requests, and closing (Conclusion or Outcome, Follow-ups, lint, status, sharing, worktrees); `investigate`
also has a postmortem reference.

The brief and `wh record list` show a record's **next step**: the first line of the latest session's
Hand-off that is not a comment, a parenthesis or a bare label (so `Next: read the restic logs` is shown;
an empty `Next:` is skipped). When no session has one, the first line of "Where it stands" is used.

A session writes only its own session file. Main files are shared: keep "Where it stands" (investigation) or
the Plan (workstream) current, tick Plan items as they are done, and log every other Plan change under Changes
with the date and why.

## Evidence

Anything someone needs to check or continue the work goes in the record's `evidence/`: command output, logs,
notes, data files and the scripts that produced them. Never only in a temp folder. Raw data with personal
details stays in `scratch/` (gitignored), with only the script that made it in `evidence/`. Files over 5 MB
are held back by autosave.

## Autosave

At the end of every turn the stop hook commits changed files under `records/`:

1. Skipped when the config does not load, or a merge or rebase is in progress in the repo holding `records/`
   (a note says so).
2. Changed and untracked files under `records/` are grouped by record (`investigations/<folder>`,
   `workstreams/<folder>`, `signals/<month>`). **Machine state is never a record**: a top-level dot-folder
   other than `.github` (such as `.cache/`), `node_modules/`, and any path the ignore rules match (a tracked file
   too) are left out. A top-level dot-file such as `.gitignore` is saved like any file.
3. Each group is scanned for credentials, `privacy.never_mention` terms, email addresses outside
   `privacy.internal_domains` (in team mode, or when that list is set), and files over 5 MB. For a file the
   branch already has, only the **lines this change adds** are scanned, so an old line never holds a record back
   forever; a new file is scanned whole. A line with `wheelhouse:allow` (or `gitleaks:allow`, `pii:allow`) is
   skipped.
4. A group with a finding is **held back**: not committed, and a note names the file, line and kind (never the
   value). Fix it, and the next turn saves the record. A group is also held back when it **edits a frozen
   file** (below), or when a main file's front matter does not parse, has a `status:` that is not `open`,
   `paused`, `done` or `archived`, or a `share:` that is not `true` or `false`.
5. The rest is committed, only those files, with a message like `records: disk-full, backup-fails` (four
   names, then "and N more"). A file deleted since (or whose deletion is already staged) is committed as a
   deletion; one git no longer knows is dropped, never failing the save.
6. A record folder with a main file but no session file gets a note to add one.

Before step 2, files in a top-level dot-folder (not `.github`) that git **tracks although its ignore rules now
match them** (an older autosave committed `.cache/` before the records branch ignored it) are removed from the
index, in a commit of their own, `records: stop tracking .cache (ignored machine state; the files stay on disk)`,
with a note. The files stay on disk; once published, teammates' copies of that folder go with the next pull. It
waits while anything else is staged. A dot-folder that is tracked and not ignored is left alone (and not saved):
commit it by hand.

**Frozen files.** `records.frozen` (default `[workstreams/*/baseline.md]`) lists files, relative to `records/`,
that are written once and never edited. A workstream's `baseline.md` is written when its session 02 starts
(`wh record session`): the Goal and Plan as session 01 left them, so every later change shows against it under
Changes. Autosave holds back an edit to a frozen file that is already committed; the guard rails
`frozen-baseline` and `frozen-baseline-shell` refuse the edit before it happens.

Autosave commits in whichever git repo holds `records/` (the records branch, or the default branch before
`wh record migrate`) and **never pushes**: publishing is separate ([below](#sharing)). Don't commit records by
hand. Without session hooks (a harness that has none), run `wh record save` at the end of a turn.
Separately, the stop hook nudges once when a record's files changed this turn but none of its session files
did.

## Sharing

Every record is committed on this machine; only **shared** ones ever leave it.

|                  |                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New records      | private in team mode, shared in solo mode; `records.share_new` (config) changes the default, `wh record new --private` makes one private                                                                                                                                                                                                 |
| Make one shared  | `wh record share <slug>` (or "share it"). One way: a published record stays published                                                                                                                                                                                                                                                    |
| Publish          | `wh record push`, and after each turn automatically when shared records changed (`records.autopush: false` turns that off for you): at once for a new record, a new session file or a status or share change, otherwise at most every ten minutes. A conflict becomes a note on the next prompt; so does a third failed attempt in a row |
| Bring in others' | `wh record pull`, and in the background at session start (at most every 10 minutes)                                                                                                                                                                                                                                                      |
| See the split    | `wh record pending`: what would be published, what stays private                                                                                                                                                                                                                                                                         |

`wh record push`:

1. runs autosave, then fetches `origin/records`;
2. rebases the local branch on it (`--autostash`, dropping commits that became empty). An untracked file at a
   path a commit on either side adds would stop the rebase, so it is moved to a rescue folder first and put back
   after (one that differs from the branch's stays only there, with a note). A conflict stops here:
   the rebase is aborted, the conflicting files are listed (and named in the next brief); resolve with
   `git -C records rebase origin/<branch>`, fix the files keeping both sides' meaning,
   `git -C records rebase --continue`, then push again;
3. groups what differs from `origin/records` into **units**: a record folder, `signals/<month>`, a file
   directly under a kind folder (`investigations/index.html`), or a top-level entry such as `.github` or
   `README.md`. A record unit is published when its main file is shared, or when it is already on origin (it
   cannot go private again; a note says so); other units are published. Units matching
   `records.publish_confirm` (e.g. `[.github, site]`) are left out of the automatic push after a turn and go
   only with a `wh record push` someone asked for;
4. scans what each unit adds over `origin/records` (credentials, never-mention terms, outside addresses) and
   holds back any with a finding;
5. builds **one commit on top of `origin/records`** whose tree is origin's with those units replaced by this
   machine's version, and pushes it without force, retrying (from step 1) up to 3 times when someone pushed in
   between;
6. rebuilds the local branch on the pushed commit: just that commit when nothing else differs, else one
   local commit on top holding the private records ("records: kept on this machine (…)").

A plain `git push` from `records/` would publish private records too, so the guard rail `records-raw-push`
refuses it. Editing another person's session file asks first (`foreign-session`).

Every git write in `records/` (autosave, push, pull) takes `.cache/records.lock`, which holds its owner's pid.
A lock whose owner has exited is broken at once; any lock is broken after 30 minutes. Commits wheelhouse makes
when git has no identity use the GitHub login and its noreply address when `gh` knows one.

**A rebase or merge that stopped halfway** (a run that died, or an abort that failed) leaves `records/` detached,
which `wh doctor` reports as stuck rather than "on another branch". The next push, pull, session start, turn end
or `wh doctor --fix` clears one older than ten minutes (`doctor --fix` and a failed abort, at any age), and loses
nothing: the branch ref does not move until a rebase ends, so every commit is still there, and every modified,
added or untracked file is first copied to `.cache/records-rescue/<time>/`. Then it aborts; when the abort fails
too, it removes the rebase state and checks the branch out again (an autostash goes to `git stash list`). The
rescued files are put back: one the branch has not changed since is written as it was, one both changed is merged
(`git merge-file`), and one that does not merge stays only in the rescue folder, named in the note. `wh sync`
removes rescue folders after 14 days.

The result of the last push is kept in `.cache/records-push.json`; the brief and doctor report a conflict or a
failure from it. When shared records have waited longer than `records.stale_warn_minutes` (default 60) since the
last full push, the brief opens with `records have not published since <time>: <reason>`, and `wh doctor` fails
`records/stale`, whether or not `records/` is mounted.

## Lint

`wh record lint [<slug>]` and doctor (for open and paused records) report what a later reader would trip
over:

| Problem                                                                                                       | Fix                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| front matter does not parse                                                                                   | fix the YAML between the `---` lines                                                                                      |
| no session file                                                                                               | `wh record session <slug> --angle "..."`                                                                                  |
| a `.md` in `sessions/` not named `NN-<author>-<angle>.md`                                                     | it is not read as a session; make sessions with `wh record session` and move the text into one                            |
| session number NN is used more than once                                                                      | renumber one of them; `wh record session` always picks the next free number                                               |
| a session file with no front matter, or no `author:`                                                          | make sessions with `wh record session`, or add `session`, `angle`, `date`, `author`                                       |
| Hand-off has no 'Only on this machine' line                                                                   | add `Only on this machine: none` (or the list); a list item or bold label (`- **Only on this machine:** none`) counts too |
| Hand-off: 'Only on this machine' is empty                                                                     | write `none` if nothing                                                                                                   |
| points at a temp folder                                                                                       | copy the file into `evidence/` and link that                                                                              |
| Hand-off: 'Next:' is empty (a session before the latest)                                                      | say what the next session should do                                                                                       |
| still has the template's placeholder text; Plan has an empty item; done, but the Conclusion is the template's | write it (checked once a record has a second session, or is done)                                                         |
| names `evidence/...` as code                                                                                  | link it, so the page opens it: `wh record lint --fix` does                                                                |
| links to a file that does not exist                                                                           | fix the path, or add the file                                                                                             |
| an evidence file nothing in the record mentions                                                               | link it from the session that made it (`wh record evidence <slug>` prints the links)                                      |

The temp-folder check looks for `/tmp/`, `/var/folders/`, `%TEMP%` and `\AppData\Local\Temp\`.
`wh record lint --fix` turns evidence named as code into links.

## Tidy

`wh record tidy` lists open and paused records that look finished, or have had no session for
`records.dormant_after_days` (default 14) or more, longest idle first, each with a suggestion. In team mode
only records whose latest session is yours; snoozed records are left out.

| Suggestion | When                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| close      | it looks finished ([below](#looks-finished-and-automatic-changes)), or a workstream whose Plan has ticked items and none unticked |
| park       | an open record quiet for less than twice the threshold                                                                            |
| archive    | everything else                                                                                                                   |

It changes nothing. The user decides each: **close** (consolidate, then `done`), **park** (`paused`),
**archive** (`archived`, `--note` says why) or **keep** (`wh record snooze <slug> <days>`: left out of tidy,
"looks finished" and automatic changes until then). The brief offers a tidy at most once a week.

## Looks finished and automatic changes

A record **looks finished** when:

| Kind          | When                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workstream    | every pull request its main file links (`https://github.com/<owner>/<repo>/pull/<n>`) is merged or closed, at least one merged, with at most two Plan items left |
| workstream    | every Plan item is ticked and it has been quiet for three days                                                                                                   |
| any           | its `ticket` is done: `records.ticket_done` is a command with `{ticket}` that exits 0 when it is (e.g. a tracker CLI query)                                      |
| investigation | a workstream that links it is done                                                                                                                               |

Pull requests and tickets are checked online by `wh sync` (once a day, in the background) and
`wh record health --online`; the brief reads the cache (`.cache/records-health.json`). `wh record health`
alone rechecks the rest offline.

What happens next is `records.auto_close`:

| Value               |                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `suggest` (default) | the brief lists your records that look finished, once; the user decides                                                                                                                                                                                                                                                                                                              |
| `on`                | `wh sync` closes your own (latest session yours, not snoozed): `status: done`, `closed: "<date>: closed automatically: <why>"`, `outcome: pending`. The next session's brief asks the agent to draft the Outcome (workstream) or Conclusion (investigation) from the Plan, pull requests and Hand-offs, show the user, and remove `outcome: pending`. A new session on it reopens it |
| `off`               | nothing is listed or closed                                                                                                                                                                                                                                                                                                                                                          |

`records.archive_after_days` (default `0`, off): `wh sync` archives your own open records with no session for
that many days (`archived: "<date>: no session for N days (archived automatically)"`). Paused, snoozed and
teammates' records are never touched. The brief lists what was archived in the last week; a new session reopens
one. Automatic changes are committed by autosave like any other.

## Matching prompts to records

The prompt hook lists up to three records that a prompt probably continues. Each word of the prompt (three
letters or more, common words left out) counts by how rare it is among the records, twice when it is in the
record's slug, title, summary or ticket, once when it is in its Goal, Plan, Context, Where it stands,
Conclusion, Outcome, latest Hand-off or session names; two matching words are needed. The record's ticket key in
the prompt wins outright, and its slug nearly so. Done records count at 0.6 and archived ones at 0.8, and are
marked in the hint (a new session reopens an archived one), so a returning user can carry on.
