# Configuration

Three YAML files configure an ops repo: `ops.yaml` (written by `wh ops new`), `config.yaml` (yours) and
`config.local.yaml` (yours, gitignored). `repos.yaml` is in [repos.md](repos.md), `policy/local.yaml` in
[policy.md](policy.md), `skills.yaml` in [skills.md](skills.md).

All YAML files are parsed with Bun's YAML parser plus two checks of wheelhouse's own: a **duplicate key** in a
mapping is an error with its line number, and a file may hold only **one document**.

## Secrets are refused

Every string value in `ops.yaml`, `config.yaml`, `config.local.yaml` and `repos.yaml` is checked against the
credential patterns of the scan (GitHub, GitLab, Slack, AWS, Google and `sk-` API keys, private keys, JWTs,
Azure SAS signatures, and `password: ...`-style assignments of 12+ characters). A match stops the config from
loading: `<file>: <key> looks like a credential; secrets never go in config files`. A credential belongs in
the tool's own login, the OS keychain, or a file outside the repo; a skill can require an environment
variable that names it (`env:` in [skills.md](skills.md#metadatawheelhouse)).

## ops.yaml

Written by `wh ops new`, updated by `wh ops upgrade`. Edit `name` if you like; leave `template` to the
commands.

| Key                | Meaning                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`             | the ops repo's name, shown in the brief (default: the folder name)                                                                                                                                               |
| `mode`             | `solo` or `team`. Team mode seeds the team manual, starts records private, splits the brief into yours and teammates', and always checks records for outside email addresses ([records.md](records.md#autosave)) |
| `records`          | `branch`: records live on their own branch, mounted at `records/` ([records.md](records.md#where-records-live)). Missing in ops repos from 0.3 and before, until `wh record migrate`                             |
| `template.source`  | where the kernel came from: the template's `origin` URL, or its path                                                                                                                                             |
| `template.version` | the kernel version installed (`kernel.yaml` → `version`)                                                                                                                                                         |
| `template.commit`  | the template commit installed; the base for the next upgrade's merge                                                                                                                                             |

## config.yaml

Settings, with their defaults. A missing key takes the default.

| Key                                               | Default                         | Meaning                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `privacy.never_mention`                           | `[]`                            | Terms that must never appear in records: people, customers, private projects. Case-insensitive, whole words. Autosave holds back a record that mentions one; signals replace them with `[redacted]`; `wh scan` reports them                   |
| `privacy.secret_patterns`                         | `[]`                            | More credential shapes (JavaScript regexes) for the scan: your own token formats. Autosave, the git hooks, `wh scan` and `wh wt push` refuse a line that matches                                                                              |
| `privacy.internal_domains`                        | `[]`                            | Email domains that may appear in records (subdomains included). When set, or in team mode, autosave holds back records with any other address. `users.noreply.github.com` is always allowed                                                   |
| `records.dormant_after_days`                      | `14`                            | An open or paused record with no session for this many days is quiet: listed on one line in the brief, offered for `wh record tidy`, counted by doctor                                                                                        |
| `records.share_new`                               | solo: `true`, team: `false`     | Whether new records start shared (`share: true`) or private; always shared in a sandbox ([sandbox.md](sandbox.md))                                                                                                                            |
| `records.branch`                                  | `records`                       | The orphan branch records live on (always mounted at `records/`); set it when an ops repo already has one under another name ([records.md](records.md#where-records-live))                                                                    |
| `records.frozen`                                  | `[workstreams/*/baseline.md]`   | Files under `records/` written once and never edited; autosave holds back edits to them                                                                                                                                                       |
| `records.publish_confirm`                         | `[]`                            | Units under `records/` (e.g. `.github`, `site`) published only by a `wh record push` someone asked for, never the automatic one after a turn                                                                                                  |
| `records.push_timeout`                            | `120`                           | Seconds a records push may take before it is given up; raise it for a remote that holds a push for someone's approval                                                                                                                         |
| `records.stale_warn_minutes`                      | `60`                            | Minutes shared records may wait to publish before the brief and `wh doctor` say so (with why: a stuck rebase, a conflict, a failed push)                                                                                                     |
| `records.auto_close`                              | `suggest`                       | `suggest`: the brief lists your records that look finished; `on`: `wh sync` closes them and the next session drafts the Outcome; `off`: neither ([records.md](records.md#looks-finished-and-automatic-changes))                               |
| `records.archive_after_days`                      | `0`                             | Above 0: `wh sync` archives your own open records with no session for this many days                                                                                                                                                          |
| `records.ticket_done`                             | none                            | A command with `{ticket}` that exits 0 when that ticket is done (e.g. `acli jira workitem view {ticket} --json \| grep -q '"Done"'`); makes a record with that `ticket:` look finished                                                        |
| `worktrees.cleanup`                               | `auto`                          | `auto`: `wh sync` moves finished worktrees to the trash (30 days, `wh wt restore`); `suggest`: doctor lists them for `wh wt gc`; `off`: neither                                                                                               |
| `worktrees.stale_days`                            | `14`                            | A worktree untouched this long, with no open record, counts as finished (0: never)                                                                                                                                                            |
| `shim.auto`                                       | `true`                          | Session start keeps the `wh` command current: rewrites an older wheelhouse shim on `PATH`, installs a missing one when `~/.local/bin` is on `PATH` ([hooks.md](hooks.md#session-start)). `false` leaves it alone |
| `sync.every`                                      | `60`                            | How often session start runs `wh sync` in the background: minutes, or a duration such as `30m`, `2h`, `1d`. Its checks of other hosts (template, skills, pull requests) stay once a day |
| `worktrees.max`                                   | `0`                             | Above 0: `wh wt new` refuses more pinned worktrees than this (standing ones do not count)                                                                                                                                                     |
| `records.autopush`                                | `true`                          | `false`: shared records are not published after each turn; run `wh record push` yourself. Usually set in `config.local.yaml`                                                                                                                  |
| `me.handle`                                       | your `git config user.name`     | Your name in records (session file names, `author:`), as lowercase letters, digits and dashes. Set it in `config.local.yaml`                                                                                                                  |
| `signals.enabled`                                 | `true`                          | `false` stops recording signals                                                                                                                                                                                                               |
| `signals.sink`                                    | `records`                       | `records`: signals go to `records/signals/<YYYY-MM>/<machine>.jsonl` and are committed by autosave. `local`: `.cache/signals/local.jsonl`, never committed                                                                                    |
| `signals.flush_every_hours`                       | `6`                             | How often the stop hook moves pending signals to the sink                                                                                                                                                                                     |
| `site.host`                                       | `none`                          | Where the site of shared records goes: `none` (preview with `wh site serve`), `github-pages` (deployed by a workflow on the records branch, `wh site setup`), `static` (`wh site build --out <folder>`, host it anywhere). [site.md](site.md) |
| `site.title`, `site.description`, `site.repo_url` | the ops repo's name, none, none | The site's title and subtitle, and the ops repo on its code host for "view source" links                                                                                                                                                      |
| `site.issue_url`                                  | none                            | The tracker a record's `issue:` (or older `jira:`) front-matter key links to on the site, e.g. `https://acme.atlassian.net/browse` ([site.md](site.md#pages))                                                                                 |
| `site.not_concluded`                              | none                            | Lines meaning "no conclusion yet" in this repo's own wording; a Conclusion starting with one never counts as finished                                                                                                                         |
| `site.kinds`                                      | none                            | Record kinds this repo adds to the site (digests, audits): folder, main file, `series` archive, `facets` chips, `per` grouping ([site.md](site.md#your-kinds-sitekinds))                                                                      |
| `reports.forms`                                   | none                            | Report families: a report whose `form:` names one shows in its own section ([reports.md](reports.md#report-families)) |
| `reports.kit`                                     | `report-kit`                    | The folder of the repo's own report components, imported as `@ops/report` |
| `ops.follow`                                      | origin's default branch, else `main` | The branch this checkout follows: session start fast-forwards to `origin/<follow>` when this branch is checked out and its tracked files are unchanged ([hooks.md](hooks.md#session-start)). Usually set in `config.local.yaml`, to try a feature branch |
| `ui.refresh_seconds`                              | `3`                             | How often `wh ui` refreshes records, signals, skills and doctor, in seconds (also at once when `records/` changes); git state at most every 30 s (see `wh ui`)                                                                                                                                 |
| `ui.editor`                                       | none                            | The editor `e` in `wh ui` opens files and folders in, as a command line (`nvim`, `zed`, `code -n`, `"/Applications/My Editor" -w`); wins over `$VISUAL` and `$EDITOR`. Per person: usually set in `config.local.yaml` |
| `ui.editor_mode`                                  | `auto`                          | How that editor runs: `terminal` (the UI steps aside until it exits), `gui` (started detached, the UI stays), or `auto`: known GUI editors (zed, code, cursor, windsurf, subl, JetBrains IDEs, fleet, mate, `open -a`, ...) detached, anything else (nvim, vim, nano, hx, `emacs -nw`, ...) in the terminal. Applies to `$VISUAL`/`$EDITOR` too. Usually set in `config.local.yaml` |
| `checks`                                          | `[]`                            | Your own doctor checks (below)                                                                                                                                                                                                                |
| `migrations`                                      | `[]`                            | One-time steps each checkout runs once, from the session hooks or `wh migrate` (below)                                                                                                                                                        |

Lists accept YAML lists or a comma-separated string (`never_mention: alice, project-x`).

### checks

Read-only commands `wh doctor` runs, each with a 10-second limit, in the ops repo folder, through `sh -c`
(`cmd /c` on Windows).

| Field      | Required | Meaning                                                                                                    |
| ---------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `id`       | yes      | a short name, shown in the report                                                                          |
| `run`      | yes      | the command; exit 0 means ok                                                                               |
| `fix`      | no       | what to do when it fails, shown as the fix                                                                 |
| `optional` | no       | `true`: a failure is `info`, not `warn`                                                                    |
| `online`   | no       | `true`: runs only under `wh doctor --online`, so a network or flaky check never reddens the offline report |

```yaml
checks:
  - id: compose-valid
    run: docker compose -f ~/homeserver/compose.yml config -q
    fix: Run it yourself to see what is wrong with the compose file.
  - id: grafana-login
    run: gcx whoami
    fix: gcx login
    optional: true
```

A check that is not a list, or an entry without `id` and `run`, is a doctor failure.

### migrations

One-time steps for every checkout of this ops repo: when the repo changes its layout (a folder moves, config
keys are renamed, scheduled jobs change shape), each machine has to catch up once, after a `git pull` nobody
timed. The step is the ops repo's own script; the kernel runs it, in list order, until it exits 0, and records
that per checkout in `.cache/migrations.json`.

| Field     | Required | Meaning                                                                                              |
| --------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `id`      | yes      | unique and stable, `[a-z0-9][a-z0-9.-]*`: the key the checkout remembers it by; never reuse one      |
| `run`     | yes      | the command, run from the ops repo root like `checks:` (`sh -c`, `cmd /c` on Windows); exit 0 = done |
| `why`     | yes      | one line, shown to the person: what changed and why this machine needs it                            |
| `timeout` | no       | seconds before it is killed and counted as failed (default 60)                                       |

```yaml
migrations:
  - id: 2026-11-wheelhouse-switch
    run: bun scripts/switch-to-wheelhouse.ts
    why: my-ops moved onto wheelhouse
    timeout: 120
```

The step gets `WHEELHOUSE_ROOT` (the ops repo) and `WHEELHOUSE_MIGRATION` (its id). Like `checks:`, skill checks
and recipe gates, its PATH starts with the folder of the bun running wheelhouse when it lacks it, so `bun ...`
works from a hook whose harness gave a PATH without bun. A non-zero exit records
the failure (its first 20 lines, stderr first, redacted) and stops: later steps wait, and it is tried again on
the next run. **Write each step so it can run again**: a hook may kill one at its time budget and start it
over later, and a step that half-finished before failing runs again from the top. Check before acting
("already moved? say so and exit 0").

They run from the session hooks ([hooks.md](hooks.md#one-time-steps)), from `wh migrate`
([commands.md](commands.md#migrate)) and from `wh doctor --fix`. A list that is not a list, an entry without
`id`, `run` and `why`, a bad or repeated id, an unknown field or a bad timeout is a doctor failure; the hooks
skip a malformed list and carry on.

## config.local.yaml

Gitignored. Loaded on top of `config.yaml`, key by key: a mapping merges into the mapping below it; any other
value (a list, a string, a number) replaces it. Use it for values that are private to one machine or person,
such as a `never_mention` list whose names are themselves private. It must be a regular file of your own that
nobody else can write (`chmod 600`): the loader refuses a symlink, someone else's file, or a group-writable copy,
and reports it as a config failure.

`config.local.example.yaml` is committed as a documented starting point: copy it to `config.local.yaml`.

```yaml
# config.local.yaml
privacy:
  never_mention: [alice, project-falcon] # replaces the list in config.yaml
signals:
  sink: local # only this key changes; enabled and flush_every_hours stay
ops:
  follow: my-feature # session start pulls origin/my-feature while my-feature is checked out
```

### Which file may set what

Two lists in `config.yaml` draw the line, so a safety ceiling cannot be widened from a gitignored file and a
per-person key cannot be set for everyone:

| List in config.yaml | Meaning                                                                                               | Default |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ------- |
| `team_only`         | Dotted paths the local file cannot set: its lines there are ignored, and doctor says so               | `[]`    |
| `local_only`        | Dotted paths that are yours alone: the team file's lines there are ignored. `me` is always local-only | `me`    |

A team using unattended posting would declare `team_only: [autopost, slack.channels]`, so nobody's local file
can raise a ceiling or redirect what gets posted. The lists are read from `config.yaml` only.

## Reading config from a script

```text
wh config get <dotted>          the value; a mapping prints <key><TAB>value per scalar leaf. Exit 3 when missing
wh config has <dotted>          exit 0 when set, 1 when not; prints nothing
wh config keys <dotted>         the child keys of a mapping, one per line. Exit 3 when it is not one
wh config dump                  every scalar as <path><TAB>value (or one JSON object with --json)
```

`get`, `keys` and `dump` take `--json`. Every one reads the merged view (team then local, `team_only` and
`local_only` applied), the same loader the kernel uses — the reason to prefer it over parsing the YAML in a
script.

## Environment variables

| Variable                     | Meaning                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WHEELHOUSE_ROOT`            | The ops repo to work on, instead of the one `src/cli.ts` belongs to. The hooks set it for background processes; useful to run a newer template's `wh` against an older ops repo              |
| `WHEELHOUSE_STATE_DIR`       | The per-user state folder (bare clones of the template and of skill sources). Default `$XDG_STATE_HOME/wheelhouse`, else `~/.local/state/wheelhouse`; on Windows `%LOCALAPPDATA%\wheelhouse` |
| `WHEELHOUSE_UNATTENDED`      | `1`: nobody is there to confirm, so every guard rail that would ask denies instead                                                                                                           |
| `WHEELHOUSE_NO_PUSH`         | `1`: a test run. `wh record push` refuses and the stop hook publishes nothing, so trying out a scheduled recipe never leaves the machine                                                     |
| `WHEELHOUSE_NO_SHIM`         | `1`: nothing rewrites or installs the `wh` command (session start, `wh doctor --fix`); the tests set it                                                                                                                 |
| `WHEELHOUSE_NO_SYNC`         | `1`: the session-start hook does not start the background `wh sync` (every `sync.every`)                                                                                                                               |
| `WHEELHOUSE_SIGNALS`         | `0`: no signals are recorded, whatever `signals.enabled` says                                                                                                                                |
| `WHEELHOUSE_BUN`             | Set by `wh ui` for the UI process: the Bun executable to run `wh` with                                                                                                                       |
| `WHEELHOUSE_PICK_FILE`       | Set by `wh ui --pick` for the UI process: where to write the chosen folder                                                                                                                   |
| `WHEELHOUSE_REFRESH_SECONDS` | Set by `wh ui` from `ui.refresh_seconds` for the UI process; not meant to be set by hand                                                                                                     |
| `WHEELHOUSE_EDITOR`, `WHEELHOUSE_EDITOR_MODE` | Set by `wh ui` from `ui.editor` and `ui.editor_mode` for the UI process; not meant to be set by hand |
| `WHEELHOUSE_MIGRATION`       | Set for a one-time step ([migrations](#migrations)): its id                                                                                                                                  |
| `WHEELHOUSE_RECIPE`, `WHEELHOUSE_RECIPE_MODE`, `WHEELHOUSE_RECIPE_RUN_ID` | Set for a recipe's gate and run: which recipe, `run` or `test`, and one id per run ([recipes.md](recipes.md#what-a-run-sees)) |

Read from the environment, not set by wheelhouse:

| Variable                                   | Used for                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `OPENCODE_SESSION_ID`, `CLAUDE_SESSION_ID` | the session a `wh signal note` belongs to (else the last prompt's session)                   |
| `OPENCODE`, `CLAUDECODE`                   | which harness a `wh signal note` came from                                                   |
| `CLAUDE_PROJECT_DIR`                       | in `.claude/settings.json`: where the ops repo is                                            |
| `VISUAL`, `EDITOR`                         | the editor `wh ui` opens files in when `ui.editor` is not set; doctor reports when none is set |
| `XDG_CONFIG_HOME`                          | where OpenCode's global config and user-level skills are (default `~/.config`)               |
| `XDG_STATE_HOME`, `LOCALAPPDATA`           | the default state folder (above)                                                             |
| `PATH`                                     | finding `bun`, `git`, `lazygit`, `browse` and `bin:` requirements; `wh setup shim` checks it |

Paths in `repos.yaml`, file paths in tool calls, and the `--dir` and `<folder>` arguments expand `~`, `$VAR`, `${VAR}` and `%VAR%`.
