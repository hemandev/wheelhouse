# Commands

`wh` means `bun src/cli.ts` run from the ops repo, or the `wh` command once `wh setup shim` has installed it.
Every command works on the ops repo its `src/cli.ts` belongs to, or on the folder in `WHEELHOUSE_ROOT` when
that is set ([config.md](config.md#environment-variables)).

`bun src/cli.ts help` (or `--help`, `-h`) lists the commands; `wh <command> --help` prints one command's usage.
`--version` and `-v` are the same as `wh version`. Unknown flags are usage errors.

## Exit codes

| Code | Meaning                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | ok                                                                                                                                   |
| 1    | failed: a config, record, policy, skill, signal or git error (message on stderr, prefixed `wh:`)                                     |
| 2    | usage error: unknown command or flag, missing argument; also `wh` with no arguments, and `wh ui` without a terminal                  |
| 3    | problems found or refused: doctor failures, lint problems, drift, upgrade conflicts, a guard rail that asks or denies, scan findings |

## secret

```text
wh secret store <name> [--stdin | --from-clipboard]
wh secret list
```

A credential a skill's tools need (a Slack token, an API key): stored once per user, outside every repo, in
`<state folder>/secrets.yaml` at mode 600. A skill requires it as `secret:<name>` in its front matter; doctor
reports it missing until you store it.

| Action  | Does                                                                                                                                                                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store` | writes one secret, merged into the file. The value never comes from an argument (it would sit in the shell history and the process list): piped in (`echo $TOKEN \| wh secret store slack --stdin`), from the clipboard (`--from-clipboard`), or typed at a hidden prompt when stdin is a terminal |
| `list`  | the stored names and when each was last written. Values are never printed                                                                                                                                                                                                                          |

Reading is for tools, not for the agent: Bun scripts use `read(name)` from `src/lib/creds.ts`, which holds the
file to the loader's standard (a regular file of your own, nobody else can read or write it — anything else
reads as nothing, with the reason). The guard denies the agent reading the file, and asks about a command that
names it. A script in another language reads the YAML itself; it runs as you.

## config

```text
wh config get <dotted> [--json]
wh config has <dotted>
wh config keys <dotted> [--json]
wh config dump [--json]
```

| Action | Does                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------- |
| `get`  | one setting's value; a mapping prints `<key><TAB>value` per scalar leaf. Exit 3 when the path is missing |
| `has`  | exit 0 when the path is set, 1 when not. Prints nothing, for `if wh config has ...`                      |
| `keys` | the child keys of a mapping, one per line. Exit 3 when the path is missing or not a mapping              |
| `dump` | every scalar setting as `<path><TAB>value`                                                               |

The merged view, exactly as the kernel loads it ([config.md](config.md#reading-config-from-a-script)).

## doctor

```text
wh doctor [--online] [--fix] [--json] [--all]
```

Checks this machine and this ops repo. Each finding has a state (`ok`, `info`, `warn`, `fail`), a message and
usually a fix. Sections: machine, ops, hooks, skills, mcp, browse, context, repos, records, signals, local.

| Flag       | Effect                                                                                                                                                                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--online` | also checks the template for a newer release (`git ls-remote`: the highest `vX.Y.Z` tag, compared by version; the newest commit when the template has no tags), registry skills for updates, asks `browse status` whether browse is paired, checks whether the ops repo is behind `origin/<ops.follow>` (`fresh`; on another branch it is only information), and runs `online: true` checks |
| `--fix`    | applies the safe fixes: runs pending one-time steps (as `wh migrate`), adds missing `.gitignore` lines, links `.claude/skills` to `.agents/skills` (not on Windows), installs registry skills that are missing or changed in `skills.yaml`                                                                                                         |
| `--json`   | the full report: `{at, online, counts, checks: [{id, section, state, message, fix?, auto?}], fixed}`                                                                                                                                                                                                |
| `--all`    | also prints the `ok` findings                                                                                                                                                                                                                                                                       |

A failure inside the Claude Code sandbox (a keychain or network tool) is reported as `info`: inconclusive
under the sandbox, not a broken machine — re-run with `dangerouslyDisableSandbox: true`.

The report is cached in `.cache/doctor.json`; the brief's health line and `wh ui` read it. Exit 3 when any
finding fails, else 0. Your own checks: `checks:` in [config.md](config.md#checks). One-time steps
(`migrations:`): a pending one is a warning (`<id> pending: <why>`), a failed one a failure with its first output
line, and a malformed list a failure.

## migrate

```text
wh migrate [--list] [--json]
```

Runs this checkout's pending one-time steps (`migrations:` in [config.md](config.md#migrations)) in order, each
with its own timeout and no overall budget, printing each id and why, then `done — <last line>` or `failed`
with the output kept for it. A failure stops the run; the steps after it wait. The session hooks run the same
steps within a time budget ([hooks.md](hooks.md#one-time-steps)); this is the way to finish or retry one by hand.

| Flag     | Effect                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------- |
| `--list` | every step with its state here: `pending`, `done <time>`, `failed <time> (<n> tries): <first line>`, or stopped at a hook's limit; runs nothing |
| `--json` | the run's result `{busy, steps: [{id, why, ok, exit, output, timedOut, stopped}], pending}`, or with `--list` each step with its `state` |

Exit 0 when nothing is pending afterwards (`--list`: always), 1 when a step failed or another session holds the
lock, 2 for a usage error.

## brief

```text
wh brief
```

Prints the session brief, the same text the session-start hook gives the agent ([hooks.md](hooks.md#the-brief)).
Reading it pops the pending notes in `.cache/notes.json`.

## status

```text
wh status [--dirty] [--json]
```

Every checkout this ops repo knows about: the ops repo, `records/` when it is a separate checkout, each
`path:` repo, and every git worktree of each. Columns: CHG (changed and untracked files), ↑↓ (ahead/behind
upstream), CHECKOUT, BRANCH (or `detached@<sha>`, `not git`, `missing`), STATE (merge, rebase, cherry-pick or
revert in progress), AGE (since the last commit), PATH.

| Flag      | Effect                                                                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dirty` | only checkouts with changes, commits ahead, or an operation in progress                                                                                                                                           |
| `--json`  | one object per checkout: `id, label, repo, kind (ops\|records\|repo\|worktree), path, exists, isGit, branch, oid, upstream, ahead, behind, changes, untracked, conflicts, state, lastCommit, about, protect, age` |

Read only. Exit 0.

## dashboard

```text
wh dashboard --json [--cached | --quick]
```

Everything `wh ui` shows, as one JSON object (always JSON): `generatedAt, root, ops {name, mode, version,
isOpsRepo, source}, manual {exists, path, inShort, tools}, checkoutsAt, checkouts` (a url repo with no standing
worktree has `notCloned: true` and a placeholder path) `, records, signals, skills, registry,
duplicates, doctor` (the cached report, or null) `, notes`. Read only, apart from keeping a copy in
`.cache/dashboard.json`. Exit 0. `--cached` prints that copy without building (exit 3 when there is none): `wh ui`
draws it first while a fresh one is built. `--quick` builds everything afresh except the checkouts' git state,
which it takes from that copy (`checkoutsAt` says when it was read): no `git status` in each checkout, which takes
seconds with many worktrees of a large repo. Without a copy it reads the git state. Every checkout's
`git status` runs with `--no-optional-locks`, at most four at a time.

## ui

```text
wh ui [--pick]
wh ui --web [--port N]
```

The interactive terminal dashboard. Needs a terminal on stdin and stdout (with `--pick`, stdout may be captured:
the UI then draws on the terminal directly); otherwise exits 2 and points to `wh status --json` and
`wh dashboard --json`. On first use it offers to install its dependencies in `ui/`
(`bun install --frozen-lockfile`); declining exits 1. It records the hash of `ui/bun.lock` in
`ui/node_modules/.wheelhouse-lock-hash`, and offers to reinstall when the lock has changed since (after an
upgrade); declining starts the UI as it is. The prompts and the install's output go to the terminal, never to a
captured stdout. `--pick` prints the folder chosen in the UI on exit, for
a shell function to `cd` into. Keys are listed by `?` inside the UI.

It refreshes every `ui.refresh_seconds` and when `records/` changes with `wh dashboard --json --quick`, and
reads the git state again (a full build) at start, on `r`, after an action that ran in the terminal, on opening
the Repos pane when it is older than 15 seconds, and otherwise every 30 seconds or four times as long as the last
full build took, whichever is longer. The Repos pane's title says when the git state was read.

`--web` serves the same six panes to a browser instead, at `http://localhost:7357/` (`--port N` for another; when
7357 is taken and no port was asked for, a free one; the URL is printed), until Ctrl+C. Needs no terminal and none
of the UI's dependencies. It listens on 127.0.0.1 only and answers only requests addressed to `localhost`,
`127.0.0.1` or `[::1]`. Read only: the page filters, toggles (Repos: only changes, all repos; Doctor: ok checks
too), shows each row's details and copies a record's `continue <slug>` prompt or a row's file or folder; its
only writes are Refresh (a full build) and, on the Doctor pane, rerunning doctor, both POSTs that need an
`x-wheelhouse: 1` header a page on another site cannot send. It refreshes on the schedule above; the page
polls it every 1.5 seconds and redraws only when something changed. Keys: `1`-`6` and tab for panes, `j`/`k`
and arrows to move, `/` to filter, `d`/`a` for the toggles, `y` to copy, `r` to refresh.

## record

```text
wh record new investigation|workstream <slug> --title "..." [--summary "..."] [--angle "..."] [--share|--private] [--ticket KEY] [--link <record>]...
wh record session <slug> --angle "..."
wh record list [--all] [--json]
wh record status <slug>... open|paused|done|archived [--summary "..."] [--note "why"]
wh record lint [<slug>] [--fix]
wh record evidence <slug> [--session]
wh record tidy [--json]
wh record health [--online] [--json]
wh record snooze <slug>... <days>
wh record share <slug>
wh record save
wh record push [<slug>...] [--auto]
wh record pull [--quiet]
wh record pending [--json]
wh record migrate
wh record mount
```

`<slug>` anywhere but `new` may be the slug, the folder name (`2026-11-14-disk-full`), the path relative to
the ops repo, or an absolute path.

| Action     | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new`      | creates `records/<investigations\|workstreams>/<today>-<slug>/` with the main file, `evidence/`, and session 01 (angle `start` unless `--angle`). Slug: 3-64 characters, lowercase letters, digits, dashes; unique across records. `--summary` defaults to the title. Shared or private by `records.share_new`; `--private` or `--share` decides for this one (sharing asks first). `--ticket` sets `ticket:`; each `--link <record>` adds that record to `links:`. Reports are made with `wh report new` |
| `session`  | adds the next `sessions/NN-<author>-<angle>.md` (at most 99). For a workstream, the first `session` after 01 also writes `baseline.md` (its Goal and Plan, frozen)                                                                                                                                                                                                                                                                                                                                        |
| `list`     | open and paused records, newest activity first; `--all` includes done and archived. `--json` gives `dir, kind, status, title, summary, ticket, links, last, next, shared, authors`                                                                                                                                                                                                                                                                                                                        |
| `status`   | sets `status:` in the main file's front matter, `summary:` with `--summary`, and with `--note` the reason and date (`archived:`, or `closed:` for done and paused); several `<slug>`s each get the same change. The user's call: the agent runs it only when asked                                                                                                                                                                                                                                        |
| `lint`     | prints `<record>/<file>: <problem>` for one record or all; exit 3 when any ([records.md](records.md#lint)). `--fix` first turns evidence named as code into links                                                                                                                                                                                                                                                                                                                                         |
| `evidence` | prints the record's evidence files as Markdown links, relative to its main file (`--session`: to a session file)                                                                                                                                                                                                                                                                                                                                                                                          |
| `tidy`     | open or paused records that look finished or are quiet for `records.dormant_after_days`, each with a suggestion (close, park, archive) and why; in team mode only your own; snoozed ones left out. Changes nothing. `--json` gives `dir, status, idle, suggestion, why`                                                                                                                                                                                                                                   |
| `health`   | checks which open or paused records look finished, caches it for the brief, and lists them with why. `--online` also asks the code host for pull request states and runs `records.ticket_done` ([records.md](records.md#looks-finished-and-automatic-changes))                                                                                                                                                                                                                                            |
| `snooze`   | keeps record(s) out of tidy, "looks finished" and automatic changes for that many days (`.cache/records-snooze.json`)                                                                                                                                                                                                                                                                                                                                                                                     |
| `share`    | sets `share: true` on a record; it publishes with the next push. One way                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `save`     | autosave now: commit changed record files after the scan. For harnesses without hooks. Exit 3 when something was held back                                                                                                                                                                                                                                                                                                                                                                                |
| `push`     | publishes shared records that differ from `origin/records` ([records.md](records.md#sharing)). Naming slugs limits it to those (a private one is refused). `--auto` (the stop hook's background run) prints nothing and logs problems to `.cache/hook.log`. Exit 3 on a conflict                                                                                                                                                                                                                          |
| `pull`     | fetches and rebases on `origin/records`; `--quiet` (the session-start background run) logs problems instead of printing. Exit 3 on a conflict                                                                                                                                                                                                                                                                                                                                                             |
| `pending`  | what a push would publish, what stays private, and published records marked `share: false`                                                                                                                                                                                                                                                                                                                                                                                                                |
| `migrate`  | moves records tracked on the default branch (0.3 and before) to the records branch, keeping their history, commits that on the default branch, and mounts `records/`. Uncommitted record files are saved first (as autosave would); other uncommitted changes refuse it                                                                                                                                                                                                                                   |
| `mount`    | mounts `records/` on the records branch (`records.branch`, default `records`): from `origin/<branch>` when the remote has it, else a new branch; a checkout of it in another worktree is moved to `records/` (doctor `--fix` does the same)                                                                                                                                                                                                                                                               |

Session authors are your handle: `me.handle` in `config.local.yaml`, else `git config user.name`.

```sh
wh record new investigation disk-full --title "Disk fills up overnight" --summary "Root hits 100% around 03:00"
wh record session disk-full --angle "check the log rotation"
wh record status disk-full done --summary "logrotate was disabled by the last package upgrade"
```

## repos

```text
wh repos list [--json]
wh repos render
wh repos sync [<name>] [--background]
wh repos local-files <name> [--from <folder>]
wh repos adopt <name> --from <bare repo>
wh repos path <name>
wh repos log <name> [<ref> | <a>..<b>] [-n N] [--path P] [--first-parent] [--json]
wh repos diff <name> <a>..<b> [--path P] [--stat]
wh repos show <name> [<ref>:]<path>
wh repos owners <name> <path> [--ref R] [--json]
wh repos search <name> <pattern> [--ref R] [--fixed]
```

`list` prints name, path (or url) and about for each entry in `repos.yaml`; `--json` adds `kind` and
`protect`. `render` rewrites the `repos` block in `AGENTS.md` as a table from `repos.yaml`.

The rest are for `url:` repos ([repos.md](repos.md#url-repos)) and read their mirror, no worktree needed. A
`<ref>` is a remote branch name, a tag or a commit; the default is the default branch.

| Action        | Does                                                                                                                                                                                                                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sync`        | clones or fetches the mirror (all url repos without a name, skipping `clone: on-request` ones not cloned yet) and creates or moves the standing worktree. Naming a repo clones it even when it is on request (the guard asks when it is not cloned yet; a repo already cloned is only fetched, without asking). `--background` runs it detached, logging to `.cache/wt/sync-<name>.log`                            |
| `local-files` | the repo's `local_files`, present or missing in your store; `--from <folder>` copies missing ones in                                                                                                                                                                                                                              |
| `adopt`       | moves an existing bare mirror of the repo (and its worktrees under `wt/<name>/`) into place, without cloning: HEAD and the fetch refspec set the wheelhouse way, local branches no worktree uses dropped, the worktree at the default branch made standing, branches marked as made here ([repos.md](repos.md#adopting-a-mirror)) |
| `path`        | prints the mirror's git folder (exit 3 when it is not cloned yet), for tools that read it directly                                                                                                                                                                                                                                |
| `log`         | `git log` (short hash, date, author, subject), 30 by default; a range `a..b` shows what `b` has that `a` has not. `--first-parent` follows merges only (one line per merged pull request); `--json` gives `sha, date, author, subject, pr` (the number in "… (#123)" or "Merge pull request #123")                                |
| `diff`        | the diff between two refs; `--stat` for the summary                                                                                                                                                                                                                                                                               |
| `show`        | a file at a ref (`v1.2:src/app.ts`), or at the default branch                                                                                                                                                                                                                                                                     |
| `owners`      | the owners of a path from `CODEOWNERS` (`.github/`, the root, `docs/` or `.gitlab/`; the last matching rule wins)                                                                                                                                                                                                                 |
| `search`      | `git grep` at a ref: `path:line:text`, up to 200 lines; exit 3 when nothing matches. `--fixed`: the pattern is plain text, not a regex (a flag key with dots)                                                                                                                                                                     |

A `<ref>` may also be `pr/<N>`: the pull request's head, fetched when the mirror does not have it yet.

## wt

```text
wh wt new <repo>/<slug> [--ref R | --pr N | --branch B [--from R]] [--record <slug>] [--no-install]
wh wt list [--json]
wh wt status <repo>/<slug> [--json]
wh wt run <repo>/<slug> install|codegen [--wait <seconds>]
wh wt push <repo>/<slug>
wh wt patch <repo>/<slug> <record>
wh wt rm <repo>/<slug>... [--force] [--yes]
wh wt gc [--dry-run]
wh wt trash [--json]
wh wt restore <entry>
wh wt attach <repo>/<slug> <record>
wh wt sync
```

Worktrees of `url:` repos, at `wt/<repo>/<slug>` ([repos.md](repos.md#url-repos)). A slug is lowercase
letters, digits, dots, dashes and underscores.

| Action    | Does                                                                                                                                                                                                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new`     | fetches, then makes the worktree: detached at the default branch, at `--ref`, at pull request `--pr` (its head ref, by host or `pr_ref`), or on `--branch` (tracking the remote branch when it exists, else new from `--from`). The checkout may take up to 10 minutes (a big monorepo); when it fails or times out, the half-made folder and the branch it made are removed, so running it again works. Runs `install` and `codegen` in the background unless `--no-install`, through `mise exec` when the worktree has `.tool-versions`, `.mise.toml` or `mise.toml` and mise is installed (so it gets the repo's pinned Node). `--record` attaches it to a record |
| `list`    | every worktree: where it is, uncommitted changes, unpushed commits, install state, records                                                                                                                                                                                                                                               |
| `status`  | one worktree, with its install and codegen state and logs                                                                                                                                                                                                                                                                                |
| `run`     | runs the repo's `install` or `codegen` in the worktree, in the background (a running one is waited on, not started twice); `--wait` waits that long: exit 0 when it finished, 1 when it failed (with the log's tail), 3 when it is still running                                                                                         |
| `push`    | pushes the commits of a branch made here: fetch; only when the remote branch has commits HEAD lacks, rebase onto it with `--rebase-merges` (merge commits are recreated, never flattened; uncommitted work is stashed around the rebase and stays in the worktree; a conflict aborts the rebase and fails, nothing left in progress); push without force, retry. A remote branch that is missing or already in HEAD's history is pushed onto as it is. Refuses a detached worktree, a merge or rebase in progress, or a branch not made here. When the push is refused (a pre-push hook), the message carries the hook's own error lines, or its last 15 lines. The guard asks first (`wt-push`) |
| `rm`      | saves the worktree(s) to the trash, then removes them; several ids get one confirmation. Refuses commits no remote branch has unless `--force` (they are kept in the trash as a bundle). Asks for confirmation in a terminal unless `--yes`                                                                                              |
| `patch`   | writes the worktree's changes against the default branch (its commits and uncommitted changes, new files too) to `<record>/evidence/<repo>-<slug>.patch`: an experiment kept with the record, without pushing anything                                                                                                                   |
| `gc`      | moves finished worktrees to the trash: every record using it closed, its branch merged and deleted on the remote, or untouched for `worktrees.stale_days`. Never a standing one, one with changes (mise's own untracked files, `mise.lock`, `.mise.lock`, `.mise/`, do not count), one with unpushed commits, or one that holds another worktree of the mirror (an ops repo's `records/` mount; `list` shows only the outer one, and `rm` refuses it). `--dry-run` lists them. `wh sync` does the same when `worktrees.cleanup` is `auto`                      |
| `trash`   | what is in the trash                                                                                                                                                                                                                                                                                                                     |
| `restore` | puts a trash entry back where it was: commits, uncommitted changes, untracked and ignored files                                                                                                                                                                                                                                          |
| `attach`  | lists the worktree in a record's front matter (`worktrees:`)                                                                                                                                                                                                                                                                             |
| `sync`    | the same as `wh repos sync` for every url repo, and prunes trash entries older than 30 days                                                                                                                                                                                                                                              |

In a sandbox ([sandbox.md](sandbox.md#fast-clones)) there are no mirrors. Each worktree is a fast clone, and `wh repos
sync <name>` makes the standing one. `new` and `repos sync <name>` also take `--path DIR` (repeatable, or
comma-separated: a sparse checkout) and a history window (`--since`, `--commits`, `--all-history`), and two more
actions exist:

```text
wh wt switch <repo>/<slug> --ref R                                   move a clone to another ref, in place
wh wt deepen <repo>/<slug> --since <Nd|Nw|Nm|Ny|YYYY-MM-DD> | --commits N | --all-history
```

## ops

```text
wh ops new <folder> [--mode solo|team] [--name N] [--no-skills]
wh ops drift [--json]
wh ops upgrade [--ref R] [--source S] [--dry-run] [--allow-dirty] [--json]
wh ops pull [--json]
```

**new**, run from the template checkout: creates an ops repo in `<folder>` (which must be empty or hold only
`.git`, and lie outside the template). Copies the kernel, writes the seeds (`MANUAL.md` from the solo or team
seed), `ops.yaml` and `ops.lock`, links `.claude/skills` to `.agents/skills` (macOS and Linux), runs
`git init -b main` when needed, creates the `records` branch (one commit, a README) and mounts it at
`records/`, then installs the skills in `skills.yaml` (skip with `--no-skills`). `--mode` defaults to `solo`;
`--name` defaults to the folder name. Commits nothing on the default branch.

**drift**: compares kernel files with `ops.lock`. Prints `modified` and `missing` files, or `kernel files match
ops.lock`. `--json` gives every file with `path, kind, state (ok|modified|missing|yours)`. Exit 3 when any file
is modified or missing.

**upgrade**: brings the kernel to a newer template version with a 3-way merge
([files.md](files.md#upgrade-actions)). Each changed file is printed with its action: `add`, `update`,
`merge`, `conflict`, `keep`, `remove`, `kept-removed`, `seed`. The count on the first line leaves out `keep`
(your edit stays, nothing changes) and says how many were kept. Then:

- **What's new**: the `CHANGELOG.md` sections newer than the installed version (`Unreleased` included when it
  has lines).
- **New default skills**: entries the template's `seed/skills.yaml` gained since the installed version that
  your `skills.yaml` lacks, as YAML to paste under `skills:`. The upgrade never edits `skills.yaml`; doctor
  reminds you (`new-defaults`, from `.cache/upgrade.json`) until you add them or upgrade again.

Without `--ref` the target is the latest release, the highest `vX.Y.Z` tag (pre-releases ignored), or `HEAD`
when the template has no such tags. When the installed kernel is already past that release (upgraded to a
branch or commit before), it does nothing and says so.

| Flag            | Effect                                                                                  |
| --------------- | --------------------------------------------------------------------------------------- |
| `--ref R`       | a branch, tag or commit of the template (default: the latest release, else `HEAD`)      |
| `--source S`    | the template's git URL or path (default `template.source` in `ops.yaml`)                |
| `--dry-run`     | show what would change; write nothing                                                   |
| `--allow-dirty` | run with uncommitted changes outside `records/` and `.cache/` (refused otherwise)       |
| `--json`        | `{changes: [{path, action, detail}], version, commit, ref, note?, whatsNew, newSkills}` |

Updates `ops.yaml` (`template.version`, `template.commit`) and `ops.lock`, and writes `.cache/upgrade.json`.
Never commits. Exit 3 when there are
conflicts.

```sh
wh ops upgrade --dry-run
wh ops upgrade --ref v0.3.0
wh ops upgrade --ref HEAD     # the newest commit, released or not
```

**pull**: brings the ops repo's own code up to date with the branch it follows, now; session start runs the
same in the background ([hooks.md](hooks.md#session-start)). The followed branch is `ops.follow`, else origin's
default branch (`origin/HEAD`), else `main`. Only when that branch is checked out, no tracked file is changed
and no merge, rebase, cherry-pick or revert is in progress: `git fetch origin <follow>`, then
`git merge --ff-only origin/<follow>`. It never switches branches, stashes, merges a diverged branch or touches
untracked files. Prints one line: up to date, `the ops repo moved to <sha> (<N> commits)`, or why it did not
pull (on another branch, local changes, diverged with how to resolve it, a failed fetch).

| Flag     | Effect                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--json` | `{outcome (up-to-date\|pulled\|diverged\|local-changes\|other-branch\|no-remote\|failed), follow, branch, head, remote, behind, ahead, message}` |

Exit 0 when up to date or pulled, 1 when it could not pull, 2 on a usage error. (`--quiet`, used by the hook,
prints nothing and leaves the outcome as a note for the next prompt, once.)

## skills

```text
wh skills list [--json]
wh skills sync [names...] [--force]
wh skills update [names...] [--force]
wh skills outdated
wh skills index [repos...] [--fetch] [--quiet]
wh skills find "<text>" [--limit N] [--json]
```

| Action           | Does                                                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list` (default) | every skill in every location with its source (`kernel`, `registry`, `local`, `repo`, `user`), scope and front-matter problems; then any `skills.yaml` entry that is not `ok` |
| `sync`           | installs the entries in `skills.yaml` (all, or the named ones) at the commit `skills.lock` pins, or the newest when not pinned yet; writes `skills.lock`                      |
| `update`         | the same, moving git entries to the newest commit of their `ref`                                                                                                              |
| `outdated`       | online: git entries with a newer commit, command entries whose output changed                                                                                                 |
| `index`          | the skill index of every repo in `repos.yaml` and `repos.local.yaml` (all, or the named ones): `path:` repos from their folder, mirrored `url:` repos from the mirror; `--fetch` also reads on-request repos with no mirror (a shallow copy of their skill folders); writes `.cache/skills.index.json` |
| `find`           | the indexed skills a task likely needs, with the words that matched and where to read each                                                                                    |

`sync` and `update` print `installed`, `updated`, `unchanged`, `skipped` (a locally edited skill without
`--force`, or a missing `bin:` requirement) or `failed` per skill; exit 1 when any failed. `--force` replaces a
locally edited registry skill. `index` exits 1 when a repo could not be read (its last skills are kept). See
[skills.md](skills.md#the-skill-index).

## policy

```text
wh policy list
wh policy check [--tool T] [--command "..."] [--path P] [--code "..."] [--cwd D] [--json]
wh policy test [--json]
```

`list` prints every active rule: decision, `locked`, id, the file it comes from, reason. `check` evaluates one
call the way the pre-tool hook does and prints `allow`, or `<decision>: <reason> [<rule>]`. `test` runs the cases
in `policy/tests.yaml` and prints each that fails, then how many pass; exit 3 when any fails
([policy.md](policy.md#testing-your-rules)).

| Flag              | Effect                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tool T`        | the tool name; e.g. `write`, `read`, `edit`, `execute`, or an MCP tool name. Default: `execute` with `--code`, `read` with only `--path`, else `bash` |
| `--command "..."` | the shell command                                                                                                                                     |
| `--path P`        | the file the call touches                                                                                                                             |
| `--code "..."`    | a Code Mode script (`execute`)                                                                                                                        |
| `--cwd D`         | the working directory (default: the current one)                                                                                                      |
| `--json`          | `check`: the hook result `{decision, reason?}`; `test`: every case with what it got                                                                   |

`check`: exit 0 for allow, 3 for ask or deny. Examples in [policy.md](policy.md#checking-a-call).

## scan

```text
wh scan <paths...>
```

Scans files, or folders recursively (skipping `.git` and `node_modules`), for credentials (built-in shapes and
`privacy.secret_patterns`), never-mention terms, and email addresses outside `privacy.internal_domains` (only
when that list is set; addresses at reserved domains such as `example.com` or `.test`, and asset names like
`icon@2x.png`, never count). Prints `<file>:<line>: <kind>`, never the value. A line holding `wheelhouse:allow`
(or `gitleaks:allow`, `pii:allow`) is skipped. Files over 5 MB are reported as such. Exit 3 when anything is
found. Autosave and the git hooks run the same scan ([records.md](records.md#autosave), [hooks.md](hooks.md#git-hooks)).

## redact

```text
wh redact [--count] < in > out
```

Copies stdin to stdout with what the scan flags replaced, line by line, so a script can keep or pass on text it
fetched (logs, chat, query output): a credential becomes `<removed kind>`, a `privacy.never_mention` term
`[redacted]`, an email address outside `privacy.internal_domains` `<email>`. A line holding an allow mark is
left as it is. `--count` says on stderr how many were replaced. Always exits 0.

## signal

```text
wh signal note "<what happened>" --category C --target T --basis B [--suggest "..."] [--harness H]
wh signal emit "<what happened>" --category C --target T [--basis B] [--source probe|check] [--extra k=v,...]
wh signal top [--all] [--status S] [--since D] [--category C] [--target T] [--limit N] [--json]
wh signal show <fp> [--json]
wh signal resolve <fp> --by <commit|PR|record> | --wontfix "<reason>" [--note "..."]
wh signal redact <fp>
wh signal flush
```

| Action    | Does                                                                                                                                                                                                                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emit`    | files one signal from a script (`--source probe` by default, `--basis counted-event` by default). Prints nothing and always exits 0                                                                                                                                                                                     |
| `note`    | files one signal from the agent. Prints `noted <fp> (...)`, or `not recorded` when signals are off or the text held a credential                                                                                                                                                                                        |
| `top`     | clusters, ready first: STATUS, FP, SES (sessions), PTS (points), ROUTE, target and latest evidence. Hides fixed and consent clusters unless `--all`; `--status ready\|reserved\|watching\|consent\|fixed` filters; `--since <YYYY-MM-DD \| 30d>`, `--category`, `--target <prefix>` narrow it; `--limit` defaults to 30 |
| `show`    | every signal in one cluster, oldest first, with its route                                                                                                                                                                                                                                                               |
| `resolve` | marks a cluster fixed (`--by`) or won't fix (`--wontfix`) in `resolved.jsonl`                                                                                                                                                                                                                                           |
| `redact`  | replaces your own lines of a cluster with tombstones ([signals.md](signals.md#taking-a-line-back))                                                                                                                                                                                                                      |
| `flush`   | moves pending signals to the sink now                                                                                                                                                                                                                                                                                   |

Values for `--category`, `--target`, `--basis`: [signals.md](signals.md).

```sh
wh signal note "init asked for the repo path twice" --category instruction-gap --target skill:init \
  --basis inferred --suggest "skip the path question when exploration found it"
wh signal resolve 3f9c0a1b2c3d4e5f --by a1b2c3d
```

## recipe

```text
wh recipe new <slug> --title "..." --schedule "weekdays 09:00" [--command "..."] [--harness opencode|claude|codex] [--model M]
wh recipe run <slug> [--force]
wh recipe test <slug> [--force]
wh recipe enable|disable <slug>
wh recipe due [--json]
wh recipe list [--json]
wh recipe health [<slug>] [--json]
wh recipe install [--print]
wh recipe log <slug> --tag <ok|nothing|noise|known|real|failed> [--key "..."] [--link URL] "<summary>"
wh recipe runs <slug> [--grep "..."] [--since 30d|12h] [--json]
wh recipe context <slug> [--grep "..."]
```

A recipe is a record that runs itself: each run is a session, and `state.yaml` carries what previous runs
already found, so a run reports what is new. Schedules are `daily HH:MM`, `weekdays HH:MM`, `every 30m|2h` or
`manual` (never due). A scheduled run only fires a recipe whose last test still matches
([recipes.md](recipes.md)). A recipe's `gate:` runs first: `run` and `test` print `skipped by its gate · <reason>`
and exit 0 when it says not now (a skipped test pins nothing); `--force` skips the gate (and, for `run`, the
fingerprint check). `list` and `health` show `last skipped: <reason> at <time>` when the gate skipped it since
its last run. `log` adds one line to the recipe's run log (`runs.md`): a run logs one per thing it checked, and the
runner logs the run's summary when it logged none; in a test run of that recipe it prints the line instead.
`runs` lists the log (`--grep` ignores numbers, so "75% failed" finds "60% failed"); `context` prints the recipe in
one line, how often `--grep` came up in 30 and 7 days, and the latest runs: what a run reads first
([recipes.md](recipes.md#the-run-log)).

## sync

```text
wh sync [--full]
```

The background refresh the session-start hook starts when the last one is older than `sync.every` (default an
hour, [config.md](config.md#configyaml)). Fetches the mirrors of `url:` repos (skipping one fetched in the last
ten minutes) and moves their standing worktrees forward (and prunes trash older than 30 days), checks which
records look finished and applies `records.auto_close: on` and `records.archive_after_days` to your own records,
writes `.cache/sync.json`, then runs doctor (offline) so the cached report includes what it found. Once a day
(`checked` in `.cache/sync.json`) it also asks other hosts: the template for its latest release, registry skills
for updates, and the code host and tracker for the records' pull requests and tickets; in between it keeps what
they said. After the mirrors it refreshes the skill index (`.cache/skills.index.json`); on-request repos with no
mirror are read once a day, with a small fetch each ([skills.md](skills.md#the-skill-index)). `--full` does all of it
now, and fetches every mirror. Exit 0.

## hook

```text
wh hook <event> [--harness opencode|claude-code|codex]
```

Runs one session hook with a JSON payload on stdin and prints the JSON result. Events: `session-start`,
`prompt`, `pre-tool`, `post-tool`, `stop`. With `--harness claude-code` the payload and result use Claude
Code's shapes. Use `--harness codex` for Codex command hooks. Always exits 0. See [hooks.md](hooks.md).

## git-hook

```text
wh git-hook pre-commit|pre-push
```

What `.githooks/pre-commit` and `.githooks/pre-push` run: the scan of what a commit or push adds, and the records
branch rules ([hooks.md](hooks.md#git-hooks)). `pre-push` reads git's ref lines on stdin. Exit 3 with the findings
on stderr when it refuses.

## setup

```text
wh setup shim [--dir <folder>]
```

Writes a launcher that runs an ops repo's `src/cli.ts` with Bun: `wh` (a POSIX `sh` script) in `~/.local/bin`,
or `wh.cmd` in `%USERPROFILE%\bin` on Windows. `--dir` picks another folder. The launcher runs the ops repo you
are in: it walks up from the current folder to the first one holding both `ops.yaml` and `src/cli.ts` (an ops
repo, or a worktree of one on another branch) and runs that one's kernel; outside any ops repo it runs the one it
was installed from. Warns when the folder is not on your `PATH`, or when another `wh` comes first on it.
`wh doctor` reports which `wh` is on `PATH` (`wh-command`). Nobody needs to run this to stay current: session
start rewrites an older wheelhouse shim and installs a missing one when the default folder is on `PATH`
([hooks.md](hooks.md#session-start)); `wh doctor --fix` does the same at once. `--dir` is for a folder of your
choosing.

## version

```text
wh version
```

Prints `wh <version> · kernel <ops repo kernel version> · bun <version>`.
