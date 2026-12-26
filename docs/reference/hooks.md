# Session hooks

The hooks give each session its brief, add context to prompts, enforce the guard rails, track what the
session changes, and autosave records. All decisions are in `src/lib/hook.ts`, called with one event and one
payload, returning one object. Adapters only translate.

| Harness       | Adapter                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenCode      | `.opencode/plugins/wheelhouse/index.ts`, loaded automatically; runs the kernel in-process                                                              |
| Claude Code   | `.claude/settings.json`: runs `sh "$CLAUDE_PROJECT_DIR/src/hook.sh" <event> --harness claude-code`, which runs `wh hook` ([without Bun](#without-bun)) |
| Codex | `.codex/hooks.json` runs `src/hook.sh <event> --harness codex` from the Git root |
| anything else | `wh hook <event>` with the payload on stdin                                                                                                            |

## Events

| Event               | Payload                                                           | Result                                                                   |
| ------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `session-start`     | `session_id, cwd, child?`                                         | `{context}`: the brief                                                   |
| `prompt`            | `session_id, cwd, prompt`                                         | `{context}` when there is something to add, else `{}`                    |
| `pre-tool`          | `session_id, cwd, tool, input, call_id?`                          | `{}` to allow, or `{decision: "ask"\|"deny", reason}`                    |
| `post-tool`         | `session_id, cwd, tool, input, call_id?, exit?, failed?, output?` | `{}`                                                                     |
| `post-tool-failure` | as post-tool                                                      | `{}`: post-tool for a failed call (Claude Code sends failed calls apart) |
| `permission-denied` | `session_id, tool, call_id`                                       | `{}`: an ask the user declined                                           |
| `stop`              | `session_id, cwd`                                                 | `{saved, publishing}` when records were saved, else `{}`                 |

Every payload may carry `harness`. `child: true` marks a subagent session: session-start, prompt and stop do
nothing for it; pre-tool and post-tool still run, and with `parent_session_id` its calls count towards the
parent's session state (so the parent's stop sees what the subagent wrote). Session state is updated under a
lock (`.cache/sessions/<id>.json.lock`, broken after 10 s), because Claude Code runs the hooks of parallel calls
at once. A session file in another shape (written by an older hook, before the ops repo switched to wheelhouse)
is read field by field: a list or map that is not one is read as empty, so the stop hook's record checks and
autosave still run. `input` is the tool's own arguments (`command`, `workdir`,
`filePath`, `patchText`, ...). `output` is at most 4,000 characters, sent only for failed calls.

**A hook never stops the work.** Any error returns `{}`, appends the stack to `.cache/hook.log` and files a
`failure` signal for `script:hook <event>`, counted towards the session (a subagent's, its parent's). Unknown events return `{}`.

## One-time steps

Before any event of a main session (not a subagent's), the hooks run the ops repo's pending one-time steps
(`migrations:` in config.yaml, [config.md](config.md#migrations)), so a checkout that a `git pull` just changed
catches up before the event's own work, which then reads config and the records mount as the steps left them.

- **Budget.** At most 20 s at session-start and 8 s at other events (under OpenCode, whose plugin allows less:
  12 s, 6 s for a prompt, 3 s for a tool call). Each step's own `timeout` is capped by what is left. A step
  not started within the budget stays pending for the next event; one killed at the budget is _stopped_, still
  pending, not failed. Steps must therefore be safe to run again.
- **Retries.** A step that failed or was stopped runs again only at a session start (or with `wh migrate`), so
  a broken one never slows every tool call.
- **One at a time.** A non-blocking lock (`.cache/migrations.lock`): when another session holds it, the event
  goes on at once.
- **What the session hears**, once per session and outcome: at session-start and prompt, lines before the
  context; after other events, the same lines as a note for the next prompt.

  | Outcome            | Line                                                                                                  |
  | ------------------ | ----------------------------------------------------------------------------------------------------- |
  | done               | `One-time setup (<why>): done — <its last output line>`                                               |
  | failed             | `One-time setup (<why>): failed — <first line>; run` `wh migrate` `to see why and retry.`             |
  | stopped            | `One-time setup (<why>): not finished in the time a hook has; it runs again at the next session start` |
  | another session    | `One-time setup (<why>): still running in another session.`                                           |

- **Never stops the work.** An error in this path is logged to `.cache/hook.log` and files a `failure` signal
  (`script:hook migrations`); a failed step files one too (`script:migration <id>`). A malformed list is
  skipped (doctor reports it).

## What each event does

### session-start

Records the uncommitted files of each `path:` repo (the session's baseline), starts `wh sync` in the
background when `.cache/sync.json` is older than `sync.every` (default an hour; ops repos only; never waited on; off with
`WHEELHOUSE_NO_SYNC=1`), starts `wh record pull --quiet` in the background when records live on their own branch
(every session start; only starts within 30 seconds of each other share one, `.cache/records-pull.stamp`), starts
`wh ops pull --quiet` in the background (ops repos only; the same 30-second guard, `.cache/ops-pull.stamp`; never
waited on), starts `wh skills index <repos> --fetch --quiet` in the background when a repo was added to or removed
from the map since the [skill index](skills.md#the-skill-index) last read it (ops repos only; never in a sandbox),
keeps the `wh` command current
(below), and returns the brief.

The `wh` command ([commands.md](commands.md#setup)): when `wh` on `PATH` is an older wheelhouse shim, it is
rewritten in place with the current one, keeping the ops repo it falls back to; when there is no `wh` and the
default folder (`~/.local/bin`, Windows `%USERPROFILE%\bin`) is on `PATH`, the shim is installed there. Another
program called `wh` is never touched. Either change is a note in the brief, once. It costs one small file read when
nothing needs doing. Off with `shim.auto: false` (or `WHEELHOUSE_NO_SHIM=1`); never in a sandbox.

`wh ops pull` keeps the ops repo's own code current ([commands.md](commands.md#ops)). When the checked-out
branch is `ops.follow` ([config.md](config.md#configyaml); default origin's default branch), no tracked file is
changed and no merge, rebase, cherry-pick or revert is in progress, it fetches `origin/<follow>` and
fast-forwards to it. It never switches branches, stashes, merges a diverged branch or touches untracked files.
The outcome becomes a note for the next prompt, told once (what was told is kept in `.cache/ops-pull.json`):

| Outcome       | Note                                                                                              | Told             |
| ------------- | ------------------------------------------------------------------------------------------------- | ---------------- |
| pulled        | `the ops repo moved to <sha> (<N> commits); skills and hooks on disk changed: restart the agent…` | once per pull    |
| diverged      | the local and origin commit counts, and the two ways to resolve it (the user chooses)             | once per pair    |
| local-changes | the changed tracked files (or the operation in progress): not pulling                             | at most each day |
| other-branch  | `the ops repo is on <branch>, ops.follow is <follow>: not pulling`                                | at most each day |
| failed        | why the fetch or fast-forward failed                                                              | at most each day |

Up to date, or no `origin` remote: no note. A pull that brings new `migrations:` steps needs nothing more: every
hook event reads the config afresh, so the next one runs them ([one-time steps](#one-time-steps)).

### The brief

`wh brief` prints the same text. In order:

1. `wheelhouse brief · <name> (<mode>) · kernel <version>`, and what `wh` means here.
2. "In short" from `MANUAL.md` (up to 12 lines, comments dropped), or a cue to offer the init skill's manual
   step when it is missing or still `(to fill in)`.
3. Repos: name, path (a `url:` repo: its standing worktree under `wt/`, and the url; or `[not mirrored yet]`),
   tags `[missing]`, `[N uncommitted]`, `[merge|rebase|cherry-pick|revert]`,
   `[N worktrees]`, `[protect: ...]`, then the `about` line.
4. Open records: up to 8 open or paused records active within `records.dormant_after_days`, newest first,
   tagged `[paused]`, `[private]` (not shared) and `[report]`, each with `next:` (the first Hand-off line) and
   `worktrees:` (the `url:` worktrees it uses),
   and a pointer to `wh record list` for more. In team mode they are split into **yours** (you created it or
   wrote a session) and **teammates'** (with their handles), and private records get a one-line cue that "share
   it" publishes one. When records/ should be mounted and is not, a line says to run `wh doctor --fix`; a
   conflict or failure from the last `wh record push` is named with how to resolve it.
5. Quiet records: one line naming the slugs idle for `records.dormant_after_days` or more, with a cue to offer
   "tidy my records" once.
6. Health: failing and warning counts from the cached doctor report, with the first three messages.
7. Signals: how many clusters are ready, with a cue to offer the improve skill once.
8. Notes from earlier turns.
9. In a recipe run (`WHEELHOUSE_RECIPE` set): the recipe in one line and its latest runs
   ([recipes.md](recipes.md#the-run-log)).

In the template checkout (no `ops.yaml`) the brief says so and points to the init skill.

### prompt

Sets the current session (so `wh signal note` can attribute itself), then adds, when they apply:

- `Likely repo: <name> (<path>)` ([repos.md](repos.md#routing)), chosen by repo names and `about:` lines and
  by the services the manual's Service map names ([files.md](files.md#manualmd)): a prompt naming a service
  hits the repo that answers for it.
- `Likely skills in your repos`: at most three skills from the [skill index](skills.md#the-skill-index) that
  the prompt likely needs (never the ops repo's own), each with where to read it. Recipe turns get them too: the
  alert or job text is part of their prompt.
- A correction cue, when signals are on and the prompt matches phrases like "no, ...", "nope", "wrong",
  "that's not right", "not what I asked/meant/said", "I said", "I told you", "why did you", "you shouldn't",
  "you were supposed to", "don't do that", "stop doing". It asks the agent to file a `user-correction` signal
  if wheelhouse itself was corrected, and not to mention it.
- Possibly related records with their latest hand-off ([records.md](records.md#matching-prompts-to-records)).
- Notes since the last turn.

### pre-tool

Evaluates the guard rails ([policy.md](policy.md)). Allow returns `{}`. Ask and deny return the decision and
the reason (ending in `[wheelhouse:<id>]`) and file a `guard` signal; an ask with a `call_id` is remembered.

### post-tool

Updates the session state:

- **skills used**: a `skill` tool call, or a read of `.agents/skills/<name>/SKILL.md` or
  `.claude/skills/<name>/SKILL.md`;
- **approved asks**: the call id of an earlier ask, not failed, files a `guard` signal with verdict
  `approved`;
- **failed `wh` commands**: a shell call running `wh` or `cli.ts` that exited with anything but 0 or 3 files a
  `failure` signal with the first error line;
- **declined asks** (`permission-denied`): the call id of an earlier ask files a `guard` signal with verdict
  `declined` on that rule;
- **repos touched**, **record files written**, and **files written in `path:` repos**: by write tools, and by
  shell commands through the files they write (redirects, `tee`, `cp`/`mv` targets, `sed -i`;
  [policy.md](policy.md#how-a-decision-is-made)).

The OpenCode plugin calls post-tool only for calls that matter: writes, skill loads, reads of a `SKILL.md`,
`wh` commands, failed calls and asked calls.

### stop

1. **Record checks** on the records this session changed, compared with the last autosave (`src/lib/checks.ts`).
   Each is a note for the next turn and a `check` signal, once per session:
   - a session file whose Hand-off says what is next but not what is "Only on this machine" (or "none");
   - an investigation whose session moved on while "Where it stands" did not;
   - a workstream whose Goal or Plan changed (not just a tick) with nothing new under Changes;
   - a record pointing at a temp folder (`/tmp`, `/var/folders`): a note first, a signal when it is still there
     a turn later;
   - other `wh record lint` findings: a signal only.
2. The **session line**: one `session` signal with the session's turns, tool calls, failed calls, records,
   repos and minutes so far (rewritten each turn; the flush keeps the latest). Flush pending signals (at most
   every `signals.flush_every_hours`; session lines alone never start the first publish).
3. Autosave records ([records.md](records.md#autosave)); each note it returns is kept, and held-back records
   and missing session files become `record` signals.
4. A note listing files this session wrote in `path:` repos that are still uncommitted (up to five per repo; a
   file that was already uncommitted at session start, per the baseline, is marked as such),
   asking to commit them by name when the user agrees or list them in the Hand-off. Once per distinct list.
5. A note for each record whose files changed this session while none of its session files did. Once per
   record and file count.
6. When records live on their own branch, a remote exists, `records.autopush` is not `false` and the local
   records branch is ahead of `origin/records`: `wh record push --auto` in the background (never waited on),
   right away for a new record, a new session file or a status or share change, otherwise at most every ten
   minutes (`.cache/autopush.stamp`). Its conflicts, and a third failure in a row, come back as notes.
7. Returns the records saved (`saved`) and whether a publish started (`publishing`); Claude Code shows it to
   the user as a one-line `systemMessage`.

## Claude Code translation

`wh hook <event> --harness claude-code` reads Claude Code's payload and answers in its shape.

| Claude Code input                              | Payload key                                                     |
| ---------------------------------------------- | --------------------------------------------------------------- |
| `session_id`, `cwd`, `prompt`                  | same                                                            |
| `tool_name`                                    | `tool`                                                          |
| `tool_input`                                   | `input`                                                         |
| `tool_use_id`                                  | `call_id`                                                       |
| `tool_response.exitCode` or `exit_code`        | `exit`                                                          |
| `tool_response.interrupted` or `is_error` true | `failed`                                                        |
| `tool_response.stdout` + `stderr`              | `output`                                                        |
| `error` (PostToolUseFailure)                   | `failed: true`, `output`, and `exit` when it names an exit code |
| `agent_id` (a subagent's call)                 | `child: true`, `parent_session_id` = `session_id`               |

| Result                          | Printed                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| pre-tool ask or deny            | `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask"\|"deny", "permissionDecisionReason": "..."}}` |
| session-start or prompt context | `{"hookSpecificOutput": {"hookEventName": "SessionStart"\|"UserPromptSubmit", "additionalContext": "..."}}`                       |
| stop with records saved         | `{"systemMessage": "wheelhouse saved <records> (publishing the shared ones)"}`                                                    |
| Codex | `.codex/hooks.json` runs `src/hook.sh <event> --harness codex` from the Git root |
| anything else                   | `{}`                                                                                                                              |

Events map as `SessionStart` → session-start, `UserPromptSubmit` → prompt, `PreToolUse` → pre-tool,
`PostToolUse` → post-tool, `PostToolUseFailure` → post-tool-failure, `PermissionDenied` → permission-denied,
`Stop` → stop. Timeouts in `.claude/settings.json`: 30 s, 15 s, 10 s, 10 s, 10 s, 10 s, 60 s. The tool hooks
match `Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Grep|Glob|LS|WebFetch|mcp__.*` (pre-tool; post-tool also
`Skill`), so tools the guard rails never check (task lists, subagents) do not start Bun.

**`.claude/settings.json` is shared between the kernel and you.** The kernel owns its `hooks` key, upgraded with
each release; every other top-level key (`permissions`, `enabledPlugins`, `sandbox`, `env`, ...) is yours, kept
by upgrades and not drift ([files.md](files.md)). Personal settings go in `.claude/settings.local.json`, as
Claude Code reads it.

### Without Bun

Every Claude Code hook runs `src/hook.sh`, a POSIX `sh` launcher (Git Bash's `sh` on Windows). It finds Bun on
`PATH`, else in `$BUN_INSTALL/bin`, else in `~/.bun/bin` (the installer's folder, often not yet on the `PATH`
of an app started from the desktop), and runs `bun src/cli.ts hook <event> ...` with stdin untouched. Claude
Code skips a hook that fails, so without the launcher a machine without Bun would run with no guard rails and
no word why. Without Bun:

| Event                     | Does                                                                                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session-start`, `prompt` | prints a note into the model's context: the hooks need Bun, which is not installed; ask the user to install it (`curl -fsSL https://bun.sh/install \| bash` or `brew install oven-sh/bun/bun`) and restart the agent                                    |
| `pre-tool`                | allows `Read`, `Glob`, `Grep`, `LS`, `NotebookRead`, `TodoWrite`, `WebFetch`, `WebSearch` and a `Bash` call that installs Bun (`bun.sh/install`, `bun.com/install`, or `brew install` with `bun`); blocks anything else with exit 2 and the same advice |
| the rest                  | nothing (exit 0)                                                                                                                                                                                                                                        |

The OpenCode plugin runs inside OpenCode's own Bun, so it needs no launcher.

## Codex

Open the ops repo as a trusted project and review the five hooks in `/hooks` or Settings → Hooks.
Restart and check the brief. The kernel manages the `hooks` key of `.codex/hooks.json`.
The commands need Git, sh and Bun. They use the session working directory to find the Git root.

`SessionStart` and `UserPromptSubmit` return the brief and routing hints as additional context.
`PreToolUse` checks shell commands, patches, MCP and other local calls exposed by Codex.
`PostToolUse` tracks results and changed paths. `Stop` saves records and flushes signals.
Codex sends patch text in `tool_input.command`. Wheelhouse checks the patch paths, including move destinations.

Codex currently continues a call if a hook returns an unsupported `ask`. Wheelhouse therefore returns
`deny` with the rule's reason for both ask and deny. There is no approval signal for these blocks.
Hosted tools and direct MCP App actions can bypass tool events. See [Codex hooks](https://developers.openai.com/codex/hooks/).

## OpenCode

The plugin runs the kernel in the OpenCode process, with a time limit per event (session-start 20 s, prompt
10 s, pre-tool 5 s, post-tool 5 s); a hook that runs out of time is skipped.

- The brief is produced once per session, on its first prompt or model call, and added to the system prompt
  of every model call, with the current turn's prompt context.
- pre-tool runs on OpenCode's permission check; deny and ask set the permission's effect and message.
- stop runs when a session's execution ends, as a detached `bun src/cli.ts hook stop --harness opencode`
  process (60 s), so the save finishes even after `opencode run` exits.
- Sessions with a parent are treated as subagents (`child: true`).

## Git hooks

The session hooks guard what an agent does; the git hooks guard every commit and push in the ops repo and in
`records/`, whoever makes it, in any terminal or harness. They live in `.githooks/` (managed) and run
`wh git-hook <name>`:

| Hook         | Checks                                                                                                   | Refuses                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | the lines the commit adds                                                                                | credentials and never-mention terms; in `records/` also email addresses outside `privacy.internal_domains`, as autosave checks them                 |
| `pre-push`   | the lines the push adds over what the remote has (for a new branch: over commits no remote branch holds) | the same; a push of the `records` branch that does not come from `wh record push` (it would publish private records); deleting the `records` branch |

- `core.hooksPath` is set to the absolute path of `.githooks`, so the `records/` worktree uses the same hooks.
  `wh ops new` sets it; `wh doctor --fix` and the session-start hook set it when it is unset or points at a
  moved copy (the ops repo was moved). A hooks path you set to something else (Husky, your own) is left alone;
  doctor warns, and says how to keep both.
- The repo's own `.git/hooks/pre-commit` and `pre-push`, if any, run after the scan.
- Findings print as `path:line (kind)`, never the value. A known false positive passes with `wheelhouse:allow`
  (or `gitleaks:allow`, `pii:allow`) on that line.
- Without Bun on `PATH` a hook prints a warning and lets the commit through.
- Autosave scans before it commits, so its own commits skip the hook. `wh wt push` runs the same scan on what
  it pushes, because a `url:` repo's hooks are its own.
- Changing `core.hooksPath` from a session is refused (`hooks-path`), and so is `--no-verify` (`no-verify`).

## Heartbeat

Every event writes `.cache/heartbeat.json`, `{"<harness>": {"event": "...", "at": "<ISO time>"}}`, at most once
a minute per harness (session-start always). Doctor's hooks section reads it: "the session hooks have not run
here yet" when empty, and the last run per harness (`info` after 14 days).

## Machine state in .cache/

| Path                                            | Written by       | Holds                                                                                                                |
| ----------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| `sessions/<session id>.json`                    | hooks            | per-session state: `started`, `baseline`, `records`, `recordFiles`, `writes`, `repos`, `skills`, `asked`, `reported`, `migrations` (one-time step outcomes already told) |
| `notes.json`                                    | stop, autosave   | notes for the next turn (last 20, no repeats); popped by the brief and the prompt hook                               |
| `heartbeat.json`                                | every hook       | last event per harness                                                                                               |
| `hook.log`                                      | any hook error   | the stack and the event                                                                                              |
| `records.lock`                                  | autosave         | an exclusive lock; a holder older than two minutes is broken                                                         |
| `sync.json`                                     | `wh sync`        | `{at, template: {current, latest, version?\|error}, skills: [{name, detail}]}`; `version` is the latest release's    |
| `upgrade.json`                                  | `wh ops upgrade` | the last upgrade: `{at, from, to, newSkills}`, for doctor's `new-defaults` note                                      |
| `doctor.json`                                   | `wh doctor`      | the last report                                                                                                      |
| `skills-seen.json`                              | `wh doctor`      | skills seen before, to report new ones                                                                               |
| `signals/pending.jsonl`                         | signals          | lines not flushed yet                                                                                                |
| `signals/last_flush`                            | flush            | when pending lines were last moved                                                                                   |
| `signals/current`                               | prompt           | the current session id                                                                                               |
| `signals/local.jsonl`, `signals/resolved.jsonl` | flush, resolve   | with `signals.sink: local`                                                                                           |
| `init.json`                                     | the init skill   | progress through init, so "continue init" resumes                                                                    |
| `migrations.json`                               | one-time steps   | per step: `{ok: true, done_at}` or `{ok: false, failed_at \| stopped_at, tries, output}`                             |
| `migrations.lock`                               | one-time steps   | held while steps run; a second runner returns at once; broken when its owner is gone                                 |
| `ops-pull.stamp`, `ops-pull.json`               | `wh ops pull`    | when session start last started a pull; the notes already told, `{key: at}` (kept 30 days)                           |
| `recipes/<slug>/last-skip.json`                 | `wh recipe`      | the gate's last skip on this machine, `{at, reason}`, for `wh recipe list` and `health`                               |
| `skills.index.json`                             | `wh skills index`, `wh sync` | the [skill index](skills.md#the-skill-index) of every repo, yours included: `{version, repos: {name: {from, commit, branch, at, skills, error?}}}` |

`.cache/` is gitignored and safe to delete; the hooks recreate what they need.
