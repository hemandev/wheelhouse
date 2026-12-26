# repos.yaml

The repos this ops repo steers. The agent routes each request to one of them by its `about` line, then
follows that repo's own `AGENTS.md` and skills. `wh repos render` copies the list into the `repos` block of
`AGENTS.md`; `wh status` shows each one's git state.

```yaml
repos:
  dotfiles:
    path: ~/dotfiles
    about: Machine setup. Every installed tool is tracked here.
  homeserver:
    path: ~/homeserver
    about: Docker compose stacks and Home Assistant config for the home server.
    protect: [data/, .env, secrets/]
```

## Fields

The key is the repo's name: used in the brief, in `wh status`, in the `repo:<name>` signal target, and matched
against prompts for the likely-repo hint.

| Field            | Required             | Meaning                                                                                                                                                                                                                      |
| ---------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`           | one of `path`, `url` | A folder on this machine, worked on in place. `~`, `$VAR`, `${VAR}` and `%VAR%` expand; a relative path is relative to the ops repo                                                                                          |
| `url`            | one of `path`, `url` | A git URL (or a path to a git repo), mirrored and worked on in worktrees under `wt/<name>/` ([below](#url-repos))                                                                                                            |
| `about`          | should               | One or two lines: what the repo is and which requests belong there. Routing reads it; doctor warns when it is missing                                                                                                        |
| `protect`        | no                   | Paths inside the repo (or inside each of its worktrees) the agent asks about before touching ([below](#protect))                                                                                                             |
| `standing`       | url only             | `false`: no standing worktree at the default branch (default `true`)                                                                                                                                                         |
| `default_branch` | url only             | The default branch, when the remote's `HEAD` should not decide                                                                                                                                                               |
| `install`        | url only             | A command run in the background in each new worktree, e.g. `bun install`                                                                                                                                                     |
| `codegen`        | url only             | A command run after `install`, e.g. `make generate`                                                                                                                                                                          |
| `identity`       | url only             | `"Name <email>"`: the git identity for commits in this repo's worktrees (set on the mirror)                                                                                                                                  |
| `pr_ref`         | url only             | Where pull request heads are, with `{n}` for the number. Default by host: `refs/pull/{n}/head` (GitHub, Gitea), `refs/merge-requests/{n}/head` (GitLab), `refs/pull/{n}/merge` (Azure DevOps)                                |
| `clone`          | url only             | `auto` (default): mirrored by `wh sync` and on first use. `on-request`: only when someone runs `wh repos sync <name>` (the guard asks first); sync, doctor and history reads never clone it. For large repos you rarely need |
| `size_hint`      | url only             | Roughly how big a clone is (`1.5 GB`), said before cloning an `on-request` repo                                                                                                                                              |
| `local_files`    | url only             | Per-person files a worktree needs but git does not hold (an `.env`, a local database): one copy per person in the state folder, linked into each new worktree ([below](#local-files))                                        |
| `exclude`        | url only             | Gitignore patterns for files tools write that are never a change (added to the defaults `mise.lock`, `.mise/locks/`, `.DS_Store`)                                                                                            |
| `codegen_on`     | url only             | `new` (default): `codegen` runs after `install` in each new worktree. `demand`: only with `wh wt run <id> codegen`                                                                                                           |

Any other key is an error, and the `url only` keys are refused on a `path:` repo. A name is letters, digits,
dots, dashes and underscores. A `url` may not carry a password, a query or a fragment.

## repos.local.yaml

Yours alone (gitignored), in the same format, merged over `repos.yaml` key by key: add repos only you work on,
or change a team repo's keys for yourself (`standing: false`, your own `install`, `local_files`).

```yaml
repos:
  api:
    standing: false
  my-notes:
    path: ~/notes
    about: My own notes.
```

## url repos

A `url:` repo is cloned and managed by wheelhouse ([decision 0012](../decisions/0012-url-repos-and-worktrees.md)).

```yaml
repos:
  api:
    url: git@github.com:acme/api.git
    about: The public API. Requests about endpoints, auth and rate limits belong here.
    install: bun install
    identity: Sam Doe <sam@example.com>
    protect: [.env, migrations/]
```

- **Logins**: git runs without a terminal prompt. A private repo needs a credential helper or an SSH URL; for an
  https GitHub URL with `gh` installed, wheelhouse borrows the GitHub CLI's login when git has none
  (`gh auth login`). The same holds for a private template (`template.source`) and the records remote.
- **Mirror**: one bare clone per repo in the per-user state folder (`mirrors/<host>/<path>.git`), shared by
  every ops repo on the machine. Remote branches are `origin/*` there; local branches are only those made for
  worktrees. `wh repos sync [name]` clones or fetches it; `wh sync` (in the background, every `sync.every`, default an hour) fetches them all.
- **Standing worktree**: `wt/<name>/<default branch>`, detached at `origin/<default branch>`, moved forward by
  `wh sync` while it has no local changes. Read the repo there; it stands in for the repo in `wh status`, the
  brief and `wh ui`. It is read-only by convention: the guard asks before a write into it
  (`standing-worktree-write`), and `wh doctor` warns when it has local changes, since `wh sync` then stops
  moving it.
- **Worktrees for work**: `wh wt new <name>/<slug>` at the default branch, `--ref <branch|tag|sha>`,
  `--pr <n>`, or `--branch <name>` (an existing remote branch, or a new one from `--from`, default the default
  branch). `--record <slug>` lists it in that record's front matter (`worktrees:`), so the brief shows it and
  teammates see which checkout the work used. `install` and `codegen` run in the background
  (`wh wt status` shows them; the log is in `.cache/wt/<name>/<slug>/install.log`); with `codegen_on: demand`,
  codegen waits for `wh wt run <name>/<slug> codegen [--wait <seconds>]`, which can also rerun install. A job
  whose process went away without finishing shows as "stopped". `new` fetches the mirror at most every ten
  minutes (not at all for a full commit it already has); when the fetch fails (offline), it works from the
  last fetch and says how old that is. It names the repo's `AGENTS.md` and skills to read first.
- **Locks**: one clone or fetch of a mirror at a time (`<mirror>.lock`), so the background sync and a new
  worktree never fetch the same mirror at once.
- **Pushing**: `wh wt push <name>/<slug>` pushes a branch made here (a new `--branch`): it fetches, rebases on
  the remote branch only when that has commits HEAD lacks (keeping merge commits, `--rebase-merges`; a conflict
  aborts the rebase and fails), scans what it adds, and pushes without force, retrying when someone pushed in
  between. A refused push shows the pre-push hook's own error lines. A
  branch that came from the remote is not pushed by it (push it yourself; the guard asks).
- **Removing**: `wh wt rm <name>/<slug>` first saves, in `.cache/trash/<time>-<name>-<slug>/`: uncommitted changes
  (`changes.patch`), untracked and ignored files (`untracked.tar`, `ignored.tar`; dependency and build folders
  such as `node_modules`, `.venv`, `target`, `dist` left out), and commits no remote branch has
  (`unpushed.bundle`). Such commits make it refuse unless `--force`. Commits whose work is on the default branch
  anyway (cherry-picked, rebased, or the branch squash-merged and deleted on the remote) do not count as
  unpushed. `wh wt restore <entry>` puts it all back;
  entries older than 30 days are deleted by `wh sync`.
- **Cleanup**: `wh sync` moves finished worktrees to the same trash on its own (`worktrees.cleanup: auto`, the
  default): every record that lists it is closed, its branch was merged and deleted on the remote, or it was
  untouched for `worktrees.stale_days` (14) with no open record. Never a standing worktree, one with uncommitted
  changes, or one with unpushed commits. `wh wt gc [--dry-run]` does it now; `suggest` leaves it to doctor and
  you. `worktrees.max` caps how many pinned worktrees there may be.
- **Keeping an experiment**: `wh wt patch <name>/<slug> <record>` writes the worktree's changes into the record's
  `evidence/` as a patch.
- **History without a worktree**: `wh repos log|diff|show|owners|search <name> ...` read the mirror.
- **Cloning on request**: `wh repos list` says which repos are mirrored, not yet, or on request (with the size
  hint). `wh repos sync <name> --background` clones a large one in the background, its progress in
  `.cache/wt/sync-<name>.log`. A clone that died after `git clone` but before its first fetch is finished by the
  next use.
- The guard rails treat a worktree as part of its repo for `protect:`; `stage-all-in-path-repo` does not apply
  (a worktree holds only work made here).

## Adopting a mirror

A bare mirror made by another tool (an older layout kept them in the ops repo, `mirrors/<name>.git`, with
worktrees under `wt/<name>/`) moves in without cloning again:

```sh
wh repos adopt client --from mirrors/client.git
```

It moves the folder to the state folder, repairs its worktrees under `wt/<name>/` to point at the new place,
points HEAD at `refs/heads/<default branch>` (a HEAD on a remote ref breaks `wh wt new --branch`), sets the
fetch refspec, drops local branches no worktree has checked out, makes the worktree at the default branch the
standing one, and marks the other worktrees' branches as made here, so `wh wt push` may push them.

## local files

```yaml
repos:
  web:
    url: git@github.com:acme/web.git
    local_files: [.env, packages/backend/.data]
```

Each person keeps one copy of these in the state folder (`local-files/<host>/<path>/`), and each new worktree
gets a link to it (a copy on Windows), so `.env` is set up once, not per worktree. They are excluded in the
mirror's `info/exclude`, so they never show as changes. `wh repos local-files <name>` shows which are missing;
`--from <folder>` copies them in from an existing checkout. Reading them still asks (`env-file-read`).

## path repos

A `path:` repo holds other uncommitted work that is not the agent's, so:

- The agent never discards changes it did not make; `reset --hard`, `checkout .`, `clean`, `restore` and
  `stash` ask first (rule `discard-changes`, locked).
- It stages only the files it changed, by name: `git add -A`, `git add .`, `git add -u` and `git commit -a`
  are refused inside a `path:` repo (rule `stage-all-in-path-repo`).
- At the end of a turn, a note lists files this session wrote there that are still uncommitted.
- wheelhouse never deletes or cleans up a `path:` repo.

Git worktrees of a `path:` repo (`git worktree add`) are listed by `wh status` and counted in the brief.

## Routing

The prompt hook names a **likely repo** when the prompt contains the repo's name, or shares at least two
words (three letters or more, common words left out, a trailing `s` ignored) with its `about` line. A name
match counts three. When two repos score the same, no hint is given. Write `about` lines with the words
people actually use for that repo's requests.

## protect

Gitignore-style patterns, relative to the repo's folder, with forward slashes. A list, or a comma-separated
string.

| Pattern        | Matches                                                                                 |
| -------------- | --------------------------------------------------------------------------------------- |
| `.env`         | no slash: a file or folder named `.env` at any depth, and everything inside it          |
| `data/`        | trailing slash: a folder named `data` at any depth, and everything below it             |
| `config/*.yml` | a slash inside: anchored to the repo's folder; `config/app.yml`, not `x/config/app.yml` |
| `/backup`      | a leading slash: anchored to the repo's folder                                          |
| `*`            | anything but a slash                                                                    |
| `?`            | one character but a slash                                                               |
| `**`           | any number of folders: `**/secrets.yml`, `logs/**`                                      |

A pattern also matches everything inside what it matches (`secrets` covers `secrets/a/b`).

The locked rule `protected-paths` asks before:

- a write or edit tool touches a protected path;
- a shell command that modifies files (`rm`, `mv`, `cp`, `truncate`, `tee`, `chmod`, `chown`, `ln`, `dd`,
  `shred`, `install`, `sed -i`, `perl -i`, a `>` redirect, or PowerShell's `Remove-Item`, `Move-Item`,
  `Set-Content`, `Out-File`) names a protected path.

Reading a protected path is allowed (an `.env` file still asks, through `env-file-read`). Check a pattern:

```sh
wh policy check --tool write --path ~/homeserver/data/db.sqlite
# ask: This path is listed under protect in repos.yaml. Say what changes and why before touching it. [protected-paths]
```

## Not a git repo

A `path:` folder that is not a git repo works, but doctor warns: changes there cannot be reviewed or undone.
`git init` it, or accept the risk.
