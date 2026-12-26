# Files in an ops repo

Whose each file is decides who changes it and what an upgrade does to it.

| Owner     | Meaning                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| managed   | The kernel's. Listed in `ops.lock`; a local edit is drift (the guard asks first) and upgrades merge it                                                                                                                |
| blocked   | Managed, except named blocks between `<!-- wheelhouse:begin NAME -->` and `<!-- wheelhouse:end NAME -->`, which are yours. For a JSON file: the kernel owns the top-level keys its copy has, every other key is yours |
| seeded    | Written once by `wh ops new` (or by the upgrade that introduced it), then yours. Never changed by an upgrade                                                                                                          |
| generated | Written by a `wh` command. Commit it; don't edit it by hand                                                                                                                                                           |
| yours     | Created by you or the agent; wheelhouse reads it, never overwrites it                                                                                                                                                 |
| machine   | State on this machine only. Gitignored                                                                                                                                                                                |

## The files

| Path                               | Owner                        | What                                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AGENTS.md`                        | blocked                      | The rules every session follows. Blocks: `repos` (written by `wh repos render`) and `local` (your additions)                                                                                                                                                                                           |
| `CLAUDE.md`                        | managed                      | One line, `@AGENTS.md`, so Claude Code reads the same instructions                                                                                                                                                                                                                                     |
| `MANUAL.md`                        | seeded                       | The operating manual: what this setup is, how it runs, how you like to work. Front matter `tools:` lists the tools in use by capability. "In short" goes into every brief; a `## Service map` table (`Service \| What it is \| Repo`) routes a prompt naming a service to the repo that answers for it |
| `repos.yaml`                       | seeded                       | The repos this ops repo steers ([repos.md](repos.md))                                                                                                                                                                                                                                                  |
| `config.yaml`                      | seeded                       | Settings ([config.md](config.md))                                                                                                                                                                                                                                                                      |
| `config.local.yaml`                | machine                      | Your overrides, layered on `config.yaml`                                                                                                                                                                                                                                                               |
| `skills.yaml`                      | seeded                       | Skills installed from elsewhere ([skills.md](skills.md))                                                                                                                                                                                                                                               |
| `skills.lock`                      | generated                    | What `wh skills sync` installed                                                                                                                                                                                                                                                                        |
| `policy/kernel.yaml`               | managed                      | The kernel guard rails ([policy.md](policy.md))                                                                                                                                                                                                                                                        |
| `policy/local.yaml`                | seeded                       | Your guard rails, and kernel rules you disable                                                                                                                                                                                                                                                         |
| `repos.local.yaml`                 | yours, gitignored (optional) | Your own repos, and keys of the team's changed for you; merged over `repos.yaml`                                                                                                                                                                                                                       |
| `policy/tests.yaml`                | seeded                       | Cases your guard rails should decide a given way; `wh policy test` runs them                                                                                                                                                                                                                           |
| `policy/personal.yaml`             | yours, gitignored (optional) | Guard rails for this machine only, read last                                                                                                                                                                                                                                                           |
| `.gitignore`                       | seeded                       | Must cover `.cache/`, `config.local.yaml`, `scratch/`, `node_modules/`, and `/records/` once records are on their own branch (`wh doctor --fix` adds them); new repos also ignore `/wt/`                                                                                                               |
| `.ignore`                          | managed                      | Re-includes `records/` and `wt/` for ripgrep and everything built on it (fd, VS Code's search and Quick Open, agents' file pickers), although git ignores them                                                                                                                                         |
| `.zed/settings.json`               | seeded                       | Makes Zed index `records/` and `wt/` (`file_scan_inclusions`); yours to change                                                                                                                                                                                                                         |
| `ops.yaml`                         | generated                    | Name, mode, template source, version and commit ([config.md](config.md#opsyaml))                                                                                                                                                                                                                       |
| `ops.lock`                         | generated                    | Every kernel and seeded file with its kind and hash                                                                                                                                                                                                                                                    |
| `CHANGELOG.md`                     | managed                      | Kernel release notes; `fp:<id>` lines close signal clusters                                                                                                                                                                                                                                            |
| `src/cli.ts`, `src/lib/*.ts`       | managed                      | The kernel: the `wh` command line and its modules; `src/hook.sh` launches the Claude Code and Codex hooks                                                                                                                                                                                                        |
| `ui/`                              | managed                      | The terminal UI (`wh ui`); `ui/node_modules/` is installed on first use, reinstalled when `ui/bun.lock` changes, and gitignored                                                                                                                                                                        |
| `.opencode/plugins/wheelhouse/`    | managed                      | The OpenCode plugin                                                                                                                                                                                                                                                                                    |
| `.codex/hooks.json` | blocked (JSON) | Codex project hooks. The kernel owns the `hooks` key. |
| `.claude/settings.json`            | blocked (JSON)               | Claude Code settings: the kernel owns `hooks`; every other top-level key (permissions, plugins, sandbox) is yours and kept on upgrade                                                                                                                                                                  |
| `.githooks/`                       | managed                      | Git hooks: the scan for every commit and push ([hooks.md](hooks.md#git-hooks))                                                                                                                                                                                                                         |
| `.claude/skills`                   | generated                    | A link to `.agents/skills`, so Claude Code sees the same skills (`wh doctor --fix` recreates it). Not created on Windows, where git would commit a junction's contents as a second copy: copy the skills Claude Code needs into a `.claude/skills` folder yourself                                     |
| `.agents/skills/<kernel skill>/`   | managed                      | `init`, `setup`, `wheelhouse`, `investigate`, `workstream`, `improve`, `upgrade`                                                                                                                                                                                                                       |
| `.agents/skills/<registry skill>/` | generated                    | Installed from `skills.yaml`; carries `SOURCE.md` (and `LICENSE`)                                                                                                                                                                                                                                      |
| `.agents/skills/<your skill>/`     | yours                        | Your own skills, with their scripts inside the skill folder                                                                                                                                                                                                                                            |
| `docs/reference/`                  | managed                      | This reference                                                                                                                                                                                                                                                                                         |
| `records/`                         | yours                        | Investigations, workstreams, reports and signals ([records.md](records.md)): a worktree of the `records` branch, committed by autosave, shared ones published by `wh record push`                                                                                                                      |
| `wt/<repo>/<slug>/`                | machine                      | Worktrees of `url:` repos ([repos.md](repos.md#url-repos)): gitignored, visible to search through `.ignore`                                                                                                                                                                                            |
| `.cache/`                          | machine                      | Hook state, notes, caches ([hooks.md](hooks.md#machine-state-in-cache)); `.cache/wt/` (worktree install logs, branches made here) and `.cache/trash/` (removed worktrees, 30 days)                                                                                                                     |
| `scratch/`                         | machine                      | Raw data with personal details; never committed                                                                                                                                                                                                                                                        |

Outside the ops repo, the per-user state folder (`$XDG_STATE_HOME/wheelhouse`, `~/.local/state/wheelhouse`,
or `%LOCALAPPDATA%\wheelhouse`) holds bare clones: `templates/<hash>.git` for upgrades,
`skill-sources/<hash>.git` for registry skills, and `mirrors/<host>/<path>.git` for `url:` repos (shared by
every ops repo on the machine).

`wh ops drift` lists managed and blocked files that differ from `ops.lock`.

## ops.lock

JSON, written by `wh ops new` and `wh ops upgrade`:

```json
{
  "lock": 1,
  "template": {
    "source": "https://github.com/hemandev/wheelhouse.git",
    "version": "0.3.0",
    "commit": "<40-hex commit>"
  },
  "files": {
    "AGENTS.md": { "kind": "blocked", "sha256": "<hex>" },
    "MANUAL.md": { "kind": "seeded", "sha256": "<hex>" },
    "src/cli.ts": { "kind": "managed", "sha256": "<hex>" }
  }
}
```

- `sha256` is taken with CRLF line endings turned into LF, so Windows checkouts show no false drift.
- For a blocked file, the bodies of its named blocks are left out of the hash, so editing a block is not drift.
  For a blocked JSON file, the entry also lists the kernel's `keys`, and only those are hashed.
- A seeded file's hash is the one it had when written; after that it is yours and never compared.

Which files are kernel is decided by `kernel.yaml` in the template: `managed` and `blocked` patterns,
`seeded` (`<path>: seed/<source>`, where `{mode}` becomes `solo` or `team`), and `exclude`.

## Upgrade actions

What `wh ops upgrade` does to each file, as printed:

| Action         | Meaning                                                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update`       | untouched here, changed upstream: replaced (a blocked file keeps your blocks; a blocked JSON file keeps your keys)                                                                                                                                          |
| `merge`        | edited here and upstream: merged cleanly with `git merge-file`                                                                                                                                                                                              |
| `conflict`     | edited here and upstream with overlapping changes: `<<<<<<< yours` / `>>>>>>> upstream` markers in the file. Or no base commit to merge from, or a local file with the same name as a new kernel file: the upstream version is written to `<name>.upstream` |
| `keep`         | edited here, unchanged upstream: your edit stays                                                                                                                                                                                                            |
| `add`          | new upstream, or missing here: written                                                                                                                                                                                                                      |
| `remove`       | removed upstream, untouched here: deleted                                                                                                                                                                                                                   |
| `kept-removed` | removed upstream, edited here: kept, and no longer kernel                                                                                                                                                                                                   |
| `seed`         | a seeded file new in this version: written once, yours from now on                                                                                                                                                                                          |

Then `ops.yaml` gets the new `template.version` and `template.commit`, and `ops.lock` the new hashes. Nothing
is committed.

## skills.lock

See [skills.md](skills.md#skillslock).
