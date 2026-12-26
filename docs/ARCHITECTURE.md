# Architecture

How wheelhouse is put together, and why. For exact commands, keys and formats, see
[reference/](reference/). For the reasoning behind each major choice, see [decisions/](decisions/README.md).

## The big picture

```text
 wheelhouse template (this repo)                  your ops repo (~/ops)
 ┌───────────────────────────────┐   wh ops new   ┌────────────────────────────────────────────────┐
 │ kernel.yaml  (what is kernel) │ ─────────────► │ kernel files (managed, tracked in ops.lock)    │
 │ src/  policy/kernel.yaml      │                │   src/  ui/  policy/kernel.yaml  AGENTS.md     │
 │ .agents/skills/<kernel>       │ wh ops upgrade │   .agents/skills/<kernel>  docs/reference/     │
 │ seed/ (first copies of yours) │ ─────────────► │   .opencode/plugins/  .claude/settings.json    │
 │ ui/   docs/   tests/          │   3-way merge  │ yours: MANUAL.md repos.yaml config.yaml        │
 └───────────────────────────────┘                │   skills.yaml policy/local.yaml records/       │
                                                  └───────────────┬────────────────────────────────┘
                                                                  │ every session starts here
           ┌──────────────────────────┬───────────────────────────┼──────────────────────────────┐
           ▼                          ▼                           ▼                              ▼
   OpenCode plugin            Claude Code / Codex hooks    other harnesses              wh ui (terminal)
   (in-process, src/lib)      (wh hook <event>)            (AGENTS.md + wh brief)       (wh dashboard --json)
           │                          │
           └──────────── src/lib/hook.ts: brief · prompt routing · guard rails · tracking · autosave
                                      │
                ┌─────────────────────┼─────────────────────┬──────────────────────┐
                ▼                     ▼                     ▼                      ▼
        repos in repos.yaml    records/ (git)        .cache/ (machine)     signals → improve skill
        (worked on in place)   autosaved, scanned    notes, sessions,      → fixes you approve
                                                     heartbeat, doctor
```

The kernel is a command line (`src/cli.ts`) over a set of small modules in `src/lib/`. Each module starts
with a comment that says what it does. The OpenCode plugin and the Claude Code and Codex hooks are thin adapters over
`src/lib/hook.ts`; every decision is made there, the same way for every harness.

## The kernel versus yours

`kernel.yaml` in the template lists which files are the kernel. Every other file in an ops repo is yours.

| Kind    | Meaning                                                                                                                    | Examples                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| managed | The template owns it. A local edit shows as drift and is merged on upgrade.                                                | `src/**`, `ui/**`, `policy/kernel.yaml`, kernel skills, `docs/reference/**`, `.claude/settings.json`, `CHANGELOG.md` |
| blocked | Managed, except named blocks between `<!-- wheelhouse:begin NAME -->` and `<!-- wheelhouse:end NAME -->`, which are yours. | `AGENTS.md` (blocks `repos` and `local`)                                                                             |
| seeded  | Written once from `seed/`, then yours. Never touched by an upgrade.                                                        | `MANUAL.md`, `config.yaml`, `repos.yaml`, `skills.yaml`, `policy/local.yaml`, `.gitignore`                           |

`ops.lock` records every installed kernel file with its kind and a SHA-256 hash (line endings normalised, and
for blocked files the block bodies left out). That makes drift visible (`wh ops drift`) and lets an upgrade
tell an untouched file from an edited one. Dev tooling (`package.json`, `tests/`, lint config) stays in the
template; an ops repo needs only Bun and git.

Why: an ops repo must own its copy so it keeps working without the template, yet still receive fixes. See
[0001](decisions/0001-template-with-lock.md) and [0003](decisions/0003-kernel-versus-yours.md).

## Layout of an ops repo

```text
~/ops
├── AGENTS.md                 rules every session follows (blocked: your repos and local blocks)
├── MANUAL.md                 the operating manual; "In short" goes into every brief      (yours)
├── repos.yaml                the repos this ops repo steers                              (yours)
├── config.yaml               settings; config.local.yaml (gitignored) layers on top     (yours)
├── skills.yaml, skills.lock  third-party and generated skills, and what was installed   (yours, generated)
├── policy/kernel.yaml        kernel guard rails                                          (managed)
├── policy/local.yaml         your guard rails, and kernel rules you switch off           (yours)
├── records/                  the records branch, mounted: investigations, workstreams,
│                             reports, signals                                            (yours, autosaved)
├── wt/<repo>/<slug>/         worktrees of url: repos (mirrors live in the state folder)  (machine)
├── src/  ui/  site/          the kernel command line, the terminal UI, the site and
│                             report builder                                              (managed)
├── .agents/skills/           kernel skills, registry skills, your own skills
├── .codex/hooks.json         Codex project hooks
├── .claude/settings.json     Claude Code hooks; .claude/skills links to .agents/skills
├── .opencode/plugins/wheelhouse/  the OpenCode plugin                                   (managed)
├── docs/reference/           the reference the agent reads                               (managed)
├── ops.yaml, ops.lock        name, mode, template source and commit; kernel file hashes  (generated)
├── CHANGELOG.md              kernel release notes                                        (managed)
└── .cache/  scratch/         machine state and raw data, never committed
```

Every file is described in [reference/files.md](reference/files.md).

## A session from start to finish

Each harness event becomes one call to `handle(event, payload)` in `src/lib/hook.ts`. A hook that throws
returns `{}`, logs the stack to `.cache/hook.log` and files a `failure` signal: **a hook never stops the
work**. Every call also writes a heartbeat (`.cache/heartbeat.json`, per harness, at most once a minute
except at session start), which `wh doctor` uses to show that the hooks run.

**session-start** (skipped for subagent sessions). Records which files are already uncommitted in each `path:`
repo, starts `wh sync` in the background when the last one is more than a day old, and returns the **brief**:

1. A header: ops repo name, mode, kernel version, and what `wh` means here.
2. The "In short" section of `MANUAL.md`, or a line saying it is missing or unfilled.
3. Each repo with its path, tags (`missing`, `N uncommitted`, a merge or rebase in progress, `N worktrees`,
   `protect: ...`) and its `about` line.
4. Up to eight open or paused records that had a session recently, newest first, each with its next step (the
   first line of the latest Hand-off).
5. Records quiet for `records.dormant_after_days` or more, with a cue to offer "tidy my records".
6. A health line from the cached doctor report, when anything warns or fails.
7. How many signal clusters are ready to triage, with a cue to offer the `improve` skill.
8. Notes left by earlier turns (see stop).

**prompt** (skipped for subagents). Adds context for this turn only:

- **Likely repo**: the repo whose name appears in the prompt, or whose `about` line shares enough words with
  it. No hint when two repos tie.
- **Correction cue**: a prompt that reads like a correction ("no, ...", "that's not what I asked", "why did
  you") gets a hidden reminder to file a `user-correction` signal if it corrected wheelhouse itself. The
  prompt is never stored.
- **Possibly related records**: up to three open records whose name, title or summary match the prompt.
- Notes left since the last turn.

**pre-tool**. The policy engine decides allow, ask or deny for the call. Ask and deny become a `guard` signal;
an ask is remembered by call id so its approval can be counted later.

**post-tool**. Tracks, per session, in `.cache/sessions/<id>.json`: skills used (a `skill` call or a read of a
`SKILL.md`), repos touched, record files written, and files written in `path:` repos. A call the guard asked
about that then ran counts as approved. A `wh` command that exits with anything but 0 or 3 becomes a
`failure` signal.

**stop** (end of each turn; skipped for subagents):

1. Flush pending signals to the sink, at most every `signals.flush_every_hours`.
2. **Autosave** records (below).
3. A note when this session wrote files in a `path:` repo that are still uncommitted, so the agent can commit
   them by name or list them under "Only on this machine" in the Hand-off.
4. A **hand-off nudge** when a record changed this turn but none of its session files did.

Notes go to `.cache/notes.json` and come back in the next prompt's context, or the next brief. The
uncommitted-files note and the hand-off nudge are given once per distinct situation per session.

In OpenCode the stop hook runs as a detached `bun src/cli.ts hook stop` process, so the save outlives
`opencode run`. Full protocol: [reference/hooks.md](reference/hooks.md).

## The policy engine

Rules are data: `policy/kernel.yaml` ships with the kernel; `policy/local.yaml` is yours. A rule says what it
matches (`on`, `command`, `tool`, `path`, `path_regex`, `scope`, or a built-in `check`) and what it decides
(`ask` or `deny`, with a `reason` the agent sees). Every rule is tested against the call; the strongest match
wins: **deny > ask > allow**. Allow is what happens when nothing matches.

- Tool calls are sorted into kinds (shell, write, read, built-in, external) by tool name, so the same rules
  work across harnesses.
- For shell commands the engine also extracts the folders the command works in (`cd`, `git -C`, the
  working directory) and path-like arguments, so `scope` and `protect:` apply to shell calls too.
- `policy/local.yaml` can add rules and disable kernel rules by id, except rules marked `locked: true`.
- **Unattended runs** (`WHEELHOUSE_UNATTENDED=1`) turn every ask into a deny: nobody is there to confirm.

Why data, not code: rules can be read, tested with `wh policy check`, and extended without touching the
kernel. See [reference/policy.md](reference/policy.md) and
[0004](decisions/0004-repo-craft-kernel-safety.md).

## Records

```text
records/investigations/<YYYY-MM-DD>-<slug>/investigation.md   Context · Where it stands · Conclusion
records/workstreams/<YYYY-MM-DD>-<slug>/plan.md                Goal · Plan · Changes · Repos and branches
records/reports/<YYYY-MM-DD>-<slug>/report.mdx                 a document, built to report.html
    sessions/NN-<author>-<angle>.md                            Asked · Checked and found · Hand-off
    evidence/
```

`records/` is a worktree of the orphan `records` branch ([0011](decisions/0011-records-branch-and-sharing.md)):
the default branch ignores it, `.ignore` keeps it visible to search. `src/lib/sharing.ts` mounts it, migrates
older repos, saves, and publishes.

- One file per session, written only by that session, ending in a Hand-off with "Next:" and "Only on this
  machine:". Main files are shared and kept current.
- Statuses: `open`, `paused`, `done`, `archived`. Only the user closes or parks a record.
- **Autosave** runs at every stop. It takes a lock (`.cache/records.lock`), skips when a merge or rebase is in
  progress, groups changed files under `records/` by record, and **scans** each group for credentials,
  never-mention terms, outside email addresses (team mode or when `privacy.internal_domains` is set) and files
  over 5 MB. A group with a finding is held back with a note; the rest is committed by name with a message
  like `records: disk-full, backup-fails`. It commits in whichever git repo holds `records/`, and **never
  pushes**.
- **Sharing**: a record is private (`share: false`) or shared. `wh record push` fetches, rebases on
  `origin/records`, then builds one commit on top of it holding exactly the shared record folders (with a
  temporary index: `read-tree`, then each unit's entries from HEAD), pushes it without force, retries when
  someone pushed in between, and resets the local branch onto it (plus one local commit holding the private
  records). The stop hook runs it in the background when the branch is ahead; session start pulls.
- **Tidy**: `wh record tidy` lists records quiet for `records.dormant_after_days`, or that look finished, and
  suggests close, park or archive for each. It changes nothing; the user decides.
- **Lifecycle** (`src/lib/lifecycle.ts`): a record looks finished when its pull requests are merged, its Plan is
  ticked, its ticket is done (`records.ticket_done`) or the workstream built on it is done; `wh sync` checks it
  online and caches it for the brief. `records.auto_close` (`suggest` by default) and `records.archive_after_days`
  (off by default) let `wh sync` close or archive the user's own records; a new session reopens them.

Why records live in the ops repo's main branch for now: [0006](decisions/0006-solo-records-on-main.md).
Reference: [reference/records.md](reference/records.md).

## Signals

```text
hooks / wh signal note ─► scrub ─► .cache/signals/pending.jsonl ─► flush ─► sink ─► clusters ─► improve skill
                                                                              records/signals/<YYYY-MM>/<machine>.jsonl
                                                                              or .cache/signals/local.jsonl
```

- **Capture.** The hooks file guard decisions (and approvals), failed `wh` commands, hook errors, and record
  problems (held back by the scan, missing session file). The agent files what a hook cannot see with
  `wh signal note`: user corrections, wrong facts, instruction gaps.
- **Scrub.** A line holding a credential is dropped. Home folders, temp paths, email addresses, links, IP
  addresses and never-mention terms are replaced with placeholders. Session ids are hashed. Prompts are never
  stored.
- **Fingerprint.** SHA-256 of category, target and a normalised detail (quoted text, paths and numbers
  replaced), 16 hex characters. The same problem in different words lands in one cluster.
- **Clusters and thresholds.** Each session counts once per cluster, at its highest confidence (high 1,
  medium 0.5, low 0.25). A cluster is **ready** at 3+ sessions and 3+ points, or as soon as one signal is
  reproduced. Asks the user always approved are hidden as **consent**: the rule worked as intended.
- **Routing.** Each cluster names where its fix belongs: `local`, `upstream`, `vendored` or `repo:<name>`.
- **Closing.** A cluster is fixed when `wh signal resolve <fp>` records it, or when `fp:<id>` appears in
  `CHANGELOG.md`, so a fix released upstream closes the cluster in every ops repo after an upgrade.

Signals can be switched off (`signals.enabled: false`) or kept off git (`signals.sink: local`). Reference:
[reference/signals.md](reference/signals.md).

## Upgrades

`wh ops upgrade` clones the template bare into the per-user state folder, reads it at two commits (the one
`ops.lock` was made from, and the target), and decides per file:

| Here                             | Upstream     | Result                                                          |
| -------------------------------- | ------------ | --------------------------------------------------------------- |
| untouched                        | changed      | replaced (a blocked file keeps your blocks)                     |
| edited                           | unchanged    | kept as you have it                                             |
| edited                           | changed      | merged with `git merge-file`; conflicts left marked in the file |
| edited, no base commit available | changed      | upstream written next to it as `<name>.upstream`                |
| missing                          | still kernel | restored                                                        |
| a local file of the same name    | new          | kept; upstream written to `<name>.upstream`                     |
| untouched                        | removed      | removed                                                         |
| edited                           | removed      | kept, and no longer kernel                                      |
| seeded (yours)                   | any          | never touched; a seed new in this version is written once       |

It refuses to start with uncommitted changes outside `records/` and `.cache/` (unless `--allow-dirty`), so
the upgrade is one reviewable diff. It never commits. Why: [0001](decisions/0001-template-with-lock.md).

## Skills

Skills are found in every place a harness might load them from:

| Scope | Folders                                                                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------------- |
| ops   | `<ops>/.agents/skills`, `<ops>/.claude/skills` (a link to the first, on macOS and Linux)                         |
| user  | `~/.agents/skills`, `~/.claude/skills`, `$XDG_CONFIG_HOME/opencode/skills` (default `~/.config/opencode/skills`) |
| repo  | `<repo>/.agents/skills`, `<repo>/.claude/skills` for each `path:` repo                                           |

**Precedence** follows the rule "the repo decides craft": inside a repo, its own skills come first, then the
ops repo's, then user-level ones. `AGENTS.md` and the brief tell the agent so; `wh doctor` warns when the same
skill exists both in the ops repo and at user level, because it then loads twice or one shadows the other.

Skills in an ops repo are **kernel** (listed in `ops.lock`), **registry** (listed in `skills.yaml`, installed
by `wh skills sync`, pinned in `skills.lock`) or **local** (yours). A registry entry comes from a git repo at a
pinned commit, or from a command that prints a `SKILL.md` (`acme skill`). A skill can declare what it
`provides` and `requires`, and a read-only `check`, under `metadata.wheelhouse` in its front matter, so
doctor can tell whether it is ready. Why: [0009](decisions/0009-skills-registry.md). Reference:
[reference/skills.md](reference/skills.md).

## Doctor

`wh doctor` runs offline by default and caches its report in `.cache/doctor.json` for the brief and
the UI. Sections:

| Section          | Checks                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| machine          | Bun version, git, lazygit (for the UI), `$VISUAL`/`$EDITOR`                                                                                                                |
| ops              | config, policy and `checks:` load; ops repo is a git repo; `.gitignore` covers machine state; kernel drift; newer wheelhouse; `.claude/skills` link; `MANUAL.md` filled in |
| hooks            | OpenCode plugin present; the git hooks enabled (`core.hooksPath`); when each harness last ran the hooks                                                                    |
| skills           | front matter, duplicates, requirements and checks, `skills.yaml` state, updates, new skills                                                                                |
| mcp, browse      | MCP servers configured; browse installed and paired                                                                                                                        |
| context          | tools listed in `MANUAL.md` versus what is connected                                                                                                                       |
| repos            | each repo exists, is a git repo, has an `about` line                                                                                                                       |
| records, signals | record lint problems, quiet records, clusters ready to triage                                                                                                              |
| local            | your own `checks:` from `config.yaml`                                                                                                                                      |

`--fix` applies the safe fixes (add `.gitignore` lines, link `.claude/skills` except on Windows, install missing registry
skills). `--online` also asks the template for a newer commit, checks registry skills for updates and runs
`browse status`. The hooks start `wh sync` daily, which does the online part in the background and writes
`.cache/sync.json`, so the brief can mention a newer kernel without waiting on the network.

## url: repos and worktrees

`src/lib/worktrees.ts` ([0012](decisions/0012-url-repos-and-worktrees.md)). One bare mirror per repo in the
per-user state folder, keyed by host and path, with remote branches under `origin/*` and local branches only
for worktrees. Worktrees go to `wt/<repo>/<slug>`, so agents' file tools and search see them with ordinary
paths (`.ignore` re-includes `wt/`). What only this machine needs to know (which branches were made here, so
`wh wt push` may push them; install runs) is in `.cache/wt/`; which records use a worktree is in the record's
front matter. Removal is never lossy: a patch, two tarballs and a bundle go to `.cache/trash/` first.

## The site and reports

`site/` is a package of its own, like `ui/` ([0013](decisions/0013-site-and-reports.md)): React rendered on the
server to static HTML, with small client islands, and the report builder (MDX, data checks, Mermaid and
charts rendered at build time). The kernel only bridges to it (`src/lib/site.ts`): `wh site` and `wh report`
install its dependencies from its lockfile when needed and run `bun site/src/cli.ts` (the CLI the deploy
workflow calls directly). The deploy workflow
lives on the records branch, because pushes of that branch are what trigger publishing.

## The UI

```text
wh ui ──► ui/src/index.tsx (OpenTUI) ──► wh dashboard --json ──► src/lib/dashboard.ts
                                                                  checkouts, records, signals, skills,
                                                                  registry, cached doctor report, notes
```

The UI never reads files itself: everything it shows comes from `wh dashboard --json`, so agents and scripts
see exactly the same data. `wh ui` refuses to start without a terminal and points to `wh status --json` and
`wh dashboard --json` instead. Its dependencies (OpenTUI) live in `ui/package.json`, installed on first use.

Inside, the layout and every line on screen are pure functions (`screen.ts` for the geometry, header, tabs,
lists, details, footer and help; `home.ts` for the Home pane; `rows.ts` for the rows of each list), tested
without a terminal. `view.tsx` only places OpenTUI boxes and colours the lines with `theme.ts`.

## Cross-platform choices

- Paths go through `node:path`; comparisons are case-insensitive on Windows; patterns use forward slashes.
- External programs get argument lists, never shell strings. Only user-written commands (`checks:`, a
  skill's `check`, a `from: command` registry entry) run through `sh -c` or `cmd /c`.
- File hashes normalise CRLF to LF, so a Windows checkout with `autocrlf` shows no false drift.
- `~`, `$VAR`, `${VAR}` and `%VAR%` expand in paths. Per-user state lives in `$XDG_STATE_HOME/wheelhouse` (or
  `~/.local/state/wheelhouse`), or `%LOCALAPPDATA%\wheelhouse` on Windows.
- Policy rules cover PowerShell and `cmd` equivalents (`Remove-Item -Recurse`, `rd /s`, `iwr | iex`).
- CI runs the tests on macOS only; Linux and Windows are kept working by the rules above, not checked in CI.

Why Bun: [0008](decisions/0008-bun-and-typescript.md).

## Invariants

- **Nothing destructive happens in the background.** Background work (`wh sync`, autosave, pulling records)
  reads, reports, commits records and fast-forwards clean standing worktrees; it never deletes or rewrites
  anything of yours. The one push it makes is publishing records the user marked shared, never forced. What
  it removes is restorable: finished worktrees (no changes, nothing unpushed) go to the 30-day trash
  (`worktrees.cleanup`, on by default), and the opt-in record settings close or archive the user's own
  records, which a new session reopens.
- **Hooks never stop the work.** Every hook has a time limit in the adapter and returns `{}` on any error.
- **Secrets never go in the repo.** Config files refuse token-shaped values; autosave holds back records with
  one; signals drop lines with one; credential files are never read by the agent.
- **The repo decides craft, the ops repo decides safety.** Inside a repo, its conventions win; what needs
  confirming and what never happens is decided here, and locked rules cannot be switched off locally.
- **Conclusions are the user's call.** The agent never closes, parks or archives a record on its own. Two
  settings the user turns on are the only exceptions: `records.auto_close: on` and `records.archive_after_days`,
  which touch only the user's own records, and a new session reopens what they changed.
