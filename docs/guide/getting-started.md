# Getting started

From nothing to a first investigation in about fifteen minutes. You need a terminal and a coding agent;
the examples use [OpenCode](https://opencode.ai). Claude Code works too ([harnesses.md](harnesses.md)).

## 1. Install Bun and git

wheelhouse needs [Bun](https://bun.com) 1.3.14 or newer and git. Nothing else.

```sh
# macOS and Linux
curl -fsSL https://bun.com/install | bash
```

```powershell
# Windows (PowerShell)
powershell -c "irm bun.sh/install.ps1|iex"
```

Homebrew (`brew install oven-sh/bun/bun`) and Scoop (`scoop install bun`) work as well. Open a new terminal and
check with `bun --version` and `git --version`.

## 2. Clone the template

```sh
git clone https://github.com/hemandev/wheelhouse.git
cd wheelhouse
```

This checkout is the **template**. You do not work in it day to day; it creates your ops repo and later
supplies upgrades. Keep it, or delete it once your ops repo exists: upgrades fetch from the URL in your ops
repo's `ops.yaml`.

## 3. Say "init"

Open your agent in the checkout and say `init`:

```sh
opencode
```

The `init` skill is a conversation, one question at a time, each with a recommended answer you can accept in a
word:

1. **Who it is for**: just you, or a team. Pick solo for a first try.
2. **What kind of work**: home lab, dotfiles, notes, services, on-call, data, or something else.
3. **Name and folder**: it suggests one, such as `homelab-ops` in `~/homelab-ops`.
4. **Create it**: it runs `wh ops new <folder> --mode solo --name <name>`, which copies the kernel, seeds your
   files, runs `git init` and installs the skills in `skills.yaml`. It offers `wh setup shim` so `wh` works
   from anywhere.

Then it asks you to open your agent **in the new folder** and say `continue init`. The new folder has its own
hooks; the template checkout does not. Init picks up where it stopped:

5. **Repos**: with your consent, it looks around your home folder for git repos, notes vaults and compose
   folders, asks which to add, explores each briefly, and drafts a `repos.yaml` entry with an `about` line and
   `protect:` paths. You correct it; it runs `wh repos render`.
6. **Tools**: which chat, tracker, code host, telemetry and notes tools you use. It records them in
   `MANUAL.md` and says which are not reachable yet.
7. **Working with you**: how much to ask before acting, how much detail, what "done" means.
8. **The manual**: `MANUAL.md`, section by section, starting with a short "In short".
9. **Privacy**: names that must never appear in records.
10. **Finish**: `wh doctor` until nothing fails, a first commit, and optionally a push to a remote you
    create.

Progress is saved in `.cache/init.json`, so you can stop and say `continue init` later. Any step can be rerun
alone: "add a repo", "write the manual".

Without an agent, the first steps by hand:

```sh
bun src/cli.ts ops new ~/ops          # Windows: bun src/cli.ts ops new %USERPROFILE%\ops
cd ~/ops
bun src/cli.ts doctor
```

Then edit `repos.yaml` and `MANUAL.md` yourself ([solo.md](solo.md) has an example).

## 4. Restart the agent and read the brief

Start a new session in the ops repo. The first thing the agent gets is the **brief**: your manual's "In short",
your repos with their state, open records, and any health problems. `wh brief` prints the same text. If the
agent seems not to know your repos, the hooks did not run: see `wh doctor`'s hooks section and the `setup`
skill.

## 5. A first investigation

Ask about something real:

> The disk on the home server fills up overnight. Why?

What happens:

1. The prompt hook names the likely repo (`homeserver`) from its `about` line.
2. The agent reads that repo's `AGENTS.md` and skills, then opens a record once real digging starts:
   `wh record new investigation disk-full --title "Disk fills up overnight"`. That creates
   `records/investigations/<date>-disk-full/` with `investigation.md` and `sessions/01-start.md`.
3. It digs, saving command output in the record's `evidence/`, and explains what it found.
4. At natural pauses it updates the session file: what was asked, what was checked and found, and a
   **Hand-off** (next step, and what exists only on this machine).
5. At the end of each turn the hooks **autosave**: the record is scanned for secrets and committed in the ops
   repo. Nothing is pushed.

Tomorrow, in a new session, the brief lists `disk-full` with its next step, and "continue the disk-full
investigation" picks it up. When you are satisfied, say "consolidate": the agent writes the Conclusion and
marks the record done. It never closes a record on its own.

A change rather than a question ("move the backups to the NAS") is a **workstream**: a `plan.md` with a
checklist, kept honest across sessions.

## 6. See everything: `wh ui`

```sh
bun src/cli.ts ui
```

A terminal dashboard of your repos and their git state, records, signals, skills and doctor findings. It
installs its own dependencies on first run (you are asked). Press `?` for the keys. More in [ui.md](ui.md).

## 7. The shim

`wh setup shim` writes a small `wh` launcher into `~/.local/bin` (Windows: `%USERPROFILE%\bin`) that runs your
ops repo's kernel with Bun. Make sure that folder is on your `PATH`; the command tells you if it is not. You do
not have to run it again after an upgrade: session start keeps the launcher current, and installs it on its own
when that folder is on `PATH` and there is no `wh` yet. After
that, `wh status`, `wh doctor` and `wh ui` work from any folder. Inside another ops repo (or a worktree of one on
another branch) `wh` runs that one: it walks up to the nearest folder with `ops.yaml` and `src/cli.ts`.

## Next

- [solo.md](solo.md): a worked example for one person.
- [team.md](team.md): what team mode does today.
- [extending.md](extending.md): adding your own skills, checks and guard rails.
- [../reference/commands.md](../reference/commands.md): every command.
