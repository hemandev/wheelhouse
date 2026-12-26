# Contributing to wheelhouse

This checkout is the **template**: the kernel, the seeds an ops repo starts from, the UI, tests and docs. An
agent session here works on wheelhouse itself (the brief says so); `AGENTS.md` describes how an ops repo
behaves, which is what you are building.

## Where the work happens

[hemandev/wheelhouse](https://github.com/hemandev/wheelhouse) is the working home. Its trunk is the
**`main`** branch: changes land there and every release is cut from it.

- **Maintainers push to `main` directly**: a feature branch merged in (`git merge --ff-only` where it can be),
  with its `CHANGELOG.md` line, after `bun run verify` passes. CI runs on every push to `main`.
- **Anyone else opens a pull request against `main`**: name branches `<you>/<type>/<what>` (e.g.
  `dana/fix/record-push-timeout`), one change each, CI green (macOS), and one review from a maintainer
  (CODEOWNERS).
- **Only what every ops repo needs.** A change that is about one team (its own Slack channels, its bot, its
  skills, its guard rails) belongs in that team's ops repo (`policy/local.yaml`, `.agents/skills/`, `config.yaml`),
  not here. When an ops repo needs something the kernel can't do, add the general capability here (a config key,
  a rule field, a hook) and keep the team's use of it in the ops repo, as sandbox mode and an ops repo's
  `sandbox_pass:` list do.
- **An ops repo tries a change before it is released** by upgrading to the branch or commit:
  `wh ops upgrade --source <checkout or URL> --ref <branch|sha>`, then `wh ops upgrade` again once it is released.

## Setup

You need [Bun](https://bun.com) 1.3.14 or newer and git.

```sh
git clone https://github.com/hemandev/wheelhouse.git
cd wheelhouse
bun install            # dev tooling only: types, oxlint, Ultracite
(cd ui && bun install) # the UI's own dependencies (OpenTUI, Solid)
bun run verify
```

The kernel itself needs no install. Run the UI with `bun src/cli.ts ui` from the root; its tests are in
`ui/test/` and `tests/ui.test.ts`. To look at the UI without a terminal, `cd ui && bun test/shots.tsx <folder>
[cols] [rows]` writes every pane, in colour, with demo data, as HTML files. To try a change end to end, create a throwaway ops repo: `bun src/cli.ts ops new /tmp/ops-test`, then run
commands in it, or point the template's CLI at it with `WHEELHOUSE_ROOT=/tmp/ops-test bun src/cli.ts doctor`.

## Layout

| Path                                                                     | What                                                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `src/cli.ts`                                                             | the `wh` command line: one entry per command, with usage and flags                    |
| `src/lib/*.ts`                                                           | the kernel modules; each file starts with a comment saying what it does               |
| `policy/kernel.yaml`                                                     | kernel guard rails                                                                    |
| `.opencode/plugins/wheelhouse/index.ts`                                  | the OpenCode adapter                                                                  |
| `.codex/hooks.json` | Codex project hooks using the same launcher |
| `.claude/settings.json`, `src/hook.sh`                                   | the Claude Code hooks, and their launcher (POSIX `sh`; says "install Bun" without it) |
| `.agents/skills/`                                                        | kernel skills                                                                         |
| `seed/`                                                                  | first copies of the files an ops repo owns                                            |
| `ui/`                                                                    | the OpenTUI dashboard, with its own `package.json`; `ui/test/` stays in the template  |
| `docs/reference/`                                                        | the reference, shipped into every ops repo and read by agents                         |
| `docs/guide/`, `docs/ARCHITECTURE.md`, `docs/decisions/`, `docs/PLAN.md` | docs for people; template only                                                        |
| `tests/`                                                                 | `bun:test` suites; `tests/helpers.ts` makes temporary ops repos and git repos         |
| `kernel.yaml`                                                            | which files ship into ops repos, and how                                              |
| `scripts/release.ts`, `.github/workflows/`                               | releasing and CI; template only                                                       |

## Checks

```sh
bun run verify
```

runs, in order:

| Step                                                               | Alone                                                                                                      |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| type check                                                         | `bun run typecheck` (`bun check --no-script`)                                                              |
| formatting of code                                                 | `bun fmt --check --no-script src tests scripts .opencode ui/src ui/test` (fix: the same without `--check`) |
| lint (oxlint with Ultracite's core preset, see `oxlint.config.ts`) | `bun run lint` (fix with `bun run lint:fix`)                                                               |
| tests                                                              | `bun test` (one file: `bun test tests/policy.test.ts`)                                                     |
| UI type check and tests                                            | `cd ui && bun check --no-script && bun test` (after `bun install` in `ui/`)                                |

`tests/cli.test.ts` also fails when a doc or skill mentions a `wh` command that does not exist. CI runs the
checks on macOS; a pull request needs them green there.

## Rules

- **Bun built-ins only in `src/`.** Import `node:` modules and Bun's APIs (`Bun.YAML`, `Bun.Glob`,
  `Bun.spawn`, `Bun.semver`, `Bun.JSONC`); no npm dependencies in the kernel. The UI may have its own, in
  `ui/package.json`. Dev tooling stays in the template; an ops repo needs only Bun and git.
- **Cross-platform.** Paths through `node:path` (`join`, `resolve`, `relative`); compare with the helpers in
  `src/lib/paths.ts` (case-insensitive on Windows). Spawn programs with argument lists, never shell strings.
  Normalise CRLF before hashing or comparing text. Think about PowerShell and `cmd` equivalents when a guard
  rail matches commands.
- **Small kernel.** A feature belongs in the kernel only if every ops repo needs it. Anything about one tool,
  one team or one host is a skill or config in the ops repo.
- **Rules are data.** A new guard rail is a rule in `policy/kernel.yaml` with a test; code only for what a regex
  cannot express (a `check:`).
- **Hooks never stop the work.** A hook error returns `{}` and is logged to `.cache/hook.log`. Anything a hook
  calls must be fast and must not throw past `handle()`.
- **Nothing destructive in the background.** Background work reports and commits records; it never deletes,
  pushes or rewrites. The exceptions are restorable and switchable: worktrees go to the 30-day trash, records
  to a status a new session reverses; publishing shared records is the one push.
- **Every change adds a line to `CHANGELOG.md`** under Unreleased: what changed and why. Upgrades and the
  improve loop read it. A fix for a signal cluster cites it as `fp:<16 hex>`, which closes the cluster in every
  ops repo after upgrading.
- **`kernel.yaml` decides what ships.** A file under a managed pattern becomes part of every ops repo. A new
  seeded file needs a `seed/` source. Changing a managed pattern changes what upgrades add and remove.
- **Docs follow the code.** A new command, flag or config key gets its line in `docs/reference/`.

## How to add

### A command

1. Add an entry to `COMMANDS` in `src/cli.ts`: `usage`, `summary`, `options`, `run`. Keep the logic in a
   module under `src/lib/`, and return the exit code (0 ok, 1 failed, 2 usage, 3 problems found or refused).
2. Throw `UsageError` for bad arguments, and a module's own error class for expected failures (they print as
   `wh: <message>` and exit 1).
3. Test it in `tests/` (call the module directly, or spawn the CLI as `tests/cli.test.ts` does).
4. Document it in `docs/reference/commands.md`, and in the README's table when it is user-facing.

### A guard rail

1. Add the rule to `policy/kernel.yaml`: `id`, `decision`, `reason` saying what to do instead, and the match
   fields. Set `locked: true` only for what must never be switched off.
2. Add cases to `tests/policy.test.ts` for what it must catch and what it must leave alone (including Windows
   forms).
3. Try it: `bun src/cli.ts policy check --command "..."`.
4. Add it to the kernel rules table in `docs/reference/policy.md`.

### A kernel skill

1. Create `.agents/skills/<name>/SKILL.md` with `name` (the folder name) and a `description` that says when to
   use it and when not.
2. Add `.agents/skills/<name>/**` to `managed` in `kernel.yaml`.
3. Add a row to the skills table in `AGENTS.md`.
4. Only `wh` commands that exist may appear in it (the docs test checks).

### A doctor check

Add it to `src/lib/doctor.ts` in the right section with `add(section, id, state, message, fix, auto?)`. Use
`warn` or `fail` only for what breaks something; `info` for advice. Give every non-ok finding a fix the user
can follow. If `--fix` can apply it safely, implement it there and pass `auto`. Keep doctor offline unless
`opts.online`. Test it in `tests/doctor.test.ts`.

## Windows

CI no longer runs on Linux or Windows, so nothing checks them for you: keep to the cross-platform rules above,
and run the suite on a Windows machine before relying on a change there. Watch for path separators in output and
test expectations, CRLF in fixtures, and links (`.claude/skills` is a symlink on macOS and Linux, and is not
created on Windows, where git would commit a junction's contents).

## Releasing

A release is a push to `main`; the release workflow publishes it.

```sh
git switch main && git pull
bun run release patch --summary "One line on what this release is about" --dry-run   # look first
bun run release patch --summary "One line on what this release is about"
```

`patch`, `minor`, `major` or an explicit `X.Y.Z` (before 1.0, a breaking change is a `minor`). The script refuses
unless the checkout is clean and at the latest `origin/main`, and `CHANGELOG.md` has lines under Unreleased.
Then it:

1. moves the Unreleased lines into `## X.Y.Z`, after the summary, and leaves an empty `## Unreleased`;
2. sets the version in `kernel.yaml`, `package.json` and `VERSION` in `src/cli.ts`;
3. runs `bun run verify`;
4. commits on `main` and pushes it.

That push runs `.github/workflows/release.yml`, which checks again, tags `vX.Y.Z` and publishes a GitHub Release
with the notes. Ops repos see it in `wh doctor --online` (and the daily `wh sync`) and upgrade with
`wh ops upgrade`, which takes the latest release tag.

`bun scripts/release.ts version` prints the version (and fails if the three files disagree or `CHANGELOG.md`
has no section for it); `bun scripts/release.ts notes [X.Y.Z]` prints a version's notes. A test checks the
versions agree, so a hand edit that misses one fails CI. If the workflow failed after the push, fix the cause
and run it again from the Actions tab (it has a manual trigger); it only tags a version that has no tag yet.

## Code of conduct and security

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as described in
[SECURITY.md](SECURITY.md).
