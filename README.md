# wheelhouse

One place every agent conversation about your repos and systems starts from.

You keep a small **ops repo**. Every session with your coding agent starts there. The agent knows which repos
you have and what each is for, routes each request to the right one, follows that repo's own instructions and
skills, and keeps a **record** of real work so the next session carries on instead of starting cold.
**Guard rails** decide what needs your confirmation and what is never done. The setup **gets better over
time**: what goes wrong is noted, and fixes are proposed for you to accept or reject.

## Who it is for

- **One person**: a home server, dotfiles, a notes vault, a few side projects.
- **A team**: services, releases, on-call. Team mode adds the team manual and shares records between people:
  private until shared, published after each turn once shared ([team mode](docs/guide/team.md)).

## What a session looks like

```text
brief   homeserver ~/homeserver [2 uncommitted] · open: investigations/2026-11-10-backup-fails (next: read restic logs)
you     the nightly backup failed again
hook    Likely repo: homeserver. Possibly related: investigations/2026-11-10-backup-fails
agent   Continuing backup-fails, session 02. The NAS mount was stale at 03:00; evidence in evidence/mount.log.
agent   Hand-off: next, add a mount check before the job. Only on this machine: none.
```

## Requirements

- [Bun](https://bun.com) 1.3.14 or newer, and git. Nothing else: the kernel has no npm dependencies.
- macOS, Linux or Windows.

Install Bun with the official one-liner:

```sh
# macOS and Linux
curl -fsSL https://bun.com/install | bash
```

```powershell
# Windows (PowerShell)
powershell -c "irm bun.sh/install.ps1|iex"
```

## Quick start

```sh
git clone https://github.com/hemandev/wheelhouse.git
cd wheelhouse
opencode          # then say: init
```

The `init` skill asks a few questions, creates your ops repo, then (in the new folder) finds and describes
your repos and writes your operating manual with you. Without an agent:

```sh
bun src/cli.ts ops new ~/ops
cd ~/ops
bun src/cli.ts doctor
bun src/cli.ts setup shim     # optional: a `wh` command on your PATH
```

Step by step: [docs/guide/getting-started.md](docs/guide/getting-started.md).

## Key ideas

- **Kernel and yours.** A small versioned kernel (Bun + TypeScript) is copied into your ops repo and tracked
  by `ops.lock`. Everything else (`repos.yaml`, `MANUAL.md`, config, local guard rails, records, your skills)
  is yours and never overwritten. [Architecture](docs/ARCHITECTURE.md) · [Files](docs/reference/files.md)
- **Routing.** `repos.yaml` lists the repos you steer, each with an `about:` line. Inside a repo, its own
  `AGENTS.md` and skills decide how work is done; the ops repo decides safety. [Repos](docs/reference/repos.md)
- **Operating manual.** `MANUAL.md` says how your setup runs and how you like to work; its "In short" section
  goes into every session's brief.
- **Records.** An investigation (a question) or a workstream (a change), one file per session, each ending in
  a Hand-off. Autosaved after every turn, after a secret scan. [Records](docs/reference/records.md)
- **Guard rails as data.** Rules in `policy/kernel.yaml` and `policy/local.yaml` decide allow, ask or deny for
  each tool call; locked rules cannot be switched off. [Policy](docs/reference/policy.md)
- **Session hooks** add the brief, route prompts, enforce the guard rails and autosave records, in OpenCode,
  Claude Code and Codex. In Codex, review the hooks first. Calls requiring confirmation are blocked.
  [Hooks](docs/reference/hooks.md) · [Harnesses](docs/guide/harnesses.md)
- **Skills wherever they live.** Kernel skills, skills pinned in `skills.yaml`, your own, your repos' and your
  user-level ones, all checked by `wh doctor`. [Skills](docs/reference/skills.md)

## Commands

`wh` means `bun src/cli.ts` inside an ops repo, or the `wh` command once `wh setup shim` has run. Full
reference: [docs/reference/commands.md](docs/reference/commands.md).

| Command                                                                              | Does                                                                        |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `wh doctor [--online] [--fix] [--json] [--all]`                                      | check this machine and this ops repo, with a fix for each problem           |
| `wh migrate [--list] [--json]`                                                       | run this checkout's pending one-time steps (`migrations:` in config.yaml)  |
| `wh brief`                                                                           | print the session brief                                                     |
| `wh status [--dirty] [--json]`                                                       | every checkout (ops repo, repos, their worktrees) with its git state        |
| `wh dashboard --json`                                                                | everything the UI shows, as JSON                                            |
| `wh ui [--pick]`                                                                     | the interactive dashboard in the terminal                                   |
| `wh ui --web [--port N]`                                                             | the same dashboard in a browser, on this machine                            |
| `wh record new\|session\|list\|status\|lint\|tidy ...`                               | investigations and workstreams                                              |
| `wh repos list\|render [--json]`                                                     | the repos in `repos.yaml`; render writes their table into `AGENTS.md`       |
| `wh ops new <folder> [--mode solo\|team] [--name N] [--no-skills]`                   | create an ops repo                                                          |
| `wh ops drift [--json]`                                                              | kernel files edited locally                                                 |
| `wh ops upgrade [--ref R] [--source S] [--dry-run] [--allow-dirty] [--json]`         | bring the kernel up to a newer version                                      |
| `wh ops pull [--json]`                                                               | fast-forward the ops repo to the branch it follows (`ops.follow`)           |
| `wh wt new\|list\|push\|rm\|restore ...`                                             | worktrees of `url:` repos under `wt/<repo>/`                                |
| `wh repos log\|diff\|show\|owners\|search <repo> ...`                                | history of a `url:` repo, from its mirror                                   |
| `wh record share\|push\|pull\|migrate ...`                                           | share records through the records branch                                    |
| `wh skills list\|sync\|update\|outdated\|index\|find`                               | every skill wherever it lives; install and update the ones in `skills.yaml`; the index of your repos' skills, and the ones a task needs |
| `wh policy list \| check [--tool T] [--command "..."] [--path P] [--cwd D] [--json]` | the guard rails, and what they decide for one call                          |
| `wh scan <paths...>`                                                                 | look for credentials and never-mention terms                                |
| `wh signal note\|top\|show\|resolve\|flush ...`                                      | improvement signals                                                         |
| `wh sync`                                                                            | background refresh: mirrors hourly; newer kernel and skills daily; doctor   |
| `wh hook <event> [--harness opencode\|claude-code\|codex]`                                  | session hook entry point for harness adapters                               |
| `wh setup shim [--dir <folder>]`                                                     | put a `wh` command on your PATH                                             |
| `wh version`                                                                         | the wh, kernel and Bun versions                                             |

Exit codes: 0 ok, 1 failed, 2 usage error, 3 problems found or refused.

## Getting upstream changes

An ops repo is not a fork. It is its own git repo, and `ops.lock` remembers which template commit its kernel
came from. `wh ops upgrade` (or the `upgrade` skill) fetches the template, replaces kernel files you have not
touched, merges the ones you edited with a 3-way merge, and leaves your own files alone. Nothing is committed:
the result is a diff to review. `wh ops upgrade --dry-run` shows what would change.

## Getting better over time

The hooks note what goes wrong (guard refusals and asks, failed `wh` commands, record problems), and the agent
notes when you correct how it behaved. These **signals** are scrubbed of private details and clustered.
Once something happened in three sessions, the `improve` skill proposes the smallest fix, in your ops repo, in
the repo that owns the skill, or upstream in wheelhouse. Nothing changes until you decide.
[Signals](docs/reference/signals.md)

## Status and roadmap

0.3.0 is the first Bun release, for solo use; a home-server pilot follows. Next: repos by `url:` with mirrors
and worktrees, then team mode with shared records. See [docs/PLAN.md](docs/PLAN.md) and the
[decisions](docs/decisions/README.md) behind the design.

## Third-party skills

`skills.yaml` pins `grilling`, `research`, `code-review`, `diagnosing-bugs`, `write-a-skill` and `writing-for-agents` from
[mattpocock/skills](https://github.com/mattpocock/skills) (MIT). `wh skills sync` installs each with its
license and a `SOURCE.md` naming the commit. The optional `browse` entry is generated by the `browse` CLI when
it is installed.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and the
[code of conduct](CODE_OF_CONDUCT.md). MIT licensed: [LICENSE](LICENSE).
