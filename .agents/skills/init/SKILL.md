---
name: init
description: First-time setup of a wheelhouse ops repo, as a conversation - who it is for, what work it covers, its name and folder, the repos it steers (found with consent, explored, described), the tools in use, how the user likes to work, privacy, and the operating manual (MANUAL.md). Use when the user says "init", "set up wheelhouse", "create my ops repo", "continue init", "add a repo", "write the manual", or right after cloning the template. Not for fixing a broken machine (setup) or adding a connector later (wheelhouse).
---

# init

A guided conversation, not a form. **One question at a time**, each with a recommended answer first so it can
be accepted in a word; use the harness's question tool when it has one. Skip anything the exploration already
settled, and say in a sentence what each step is for: the user may never have seen wheelhouse. Every step
can be rerun on its own later ("add a repo" is step 5, "write the manual" is step 8).

Progress is kept in `.cache/init.json` in the ops repo (`{"step": n, "answers": {...}}`), so "continue init"
resumes where it stopped. Once the ops repo exists, the run itself is a workstream record
(`wh record new workstream setup-wheelhouse --title "Set up wheelhouse"`), so its rough edges become signals.

## Where are we?

- **No `ops.yaml` here** (this is the template checkout): steps 1 to 4, then hand over to the new repo.
- **`ops.yaml` exists**: read `.cache/init.json` and `repos.yaml`, then go to the first unfinished step. If
  everything is done, ask what to add or change.

## 1. Who is it for

> Is this just for you, or for a team? **Just me** (recommended for a first try) / a team

- **solo**: one person; records stay in this repo and nothing is shared.
- **team**: the team manual and team-flavoured questions; records are private until someone shares one, and
  shared records are published to the ops repo's remote after each turn, so teammates see them in their brief.
  Each teammate clones the repo and runs "continue init" (step 5 onwards, plus their handle).

## 2. What kind of work

> What should this help with? Pick any. **(suggest from what you see on the machine)**

Home lab or self-hosting · machine setup and dotfiles · notes and personal knowledge · software services ·
on-call and operations · data and analysis · something else (one line).

The answer shapes the manual's sections, which repos to look for, and which tools to ask about. Ask for one
sentence about the day-to-day work if the picks leave it vague.

## 3. Name and folder

Suggest a name from the answers: `homelab-ops` (home lab), `<their user name>-ops` (personal mix),
`<team>-ops` (team). Suggest `~/<name>` (Windows: `%USERPROFILE%\<name>`), outside this checkout. Confirm the
folder does not exist or is empty.

## 4. Create it

1. Run `wh ops new <folder> --mode <solo|team> --name <name>`. It copies the kernel, seeds `MANUAL.md`,
   `repos.yaml`, `config.yaml`, `skills.yaml` and `policy/local.yaml`, writes `ops.lock`, runs `git init`, and
   installs the skills from `skills.yaml` (it reports any it skipped, e.g. browse when it is not installed).
2. Write `.cache/init.json` in the new repo with the answers so far and `"step": 5`.
3. Offer `wh setup shim` so `wh` works from anywhere (it writes a launcher into `~/.local/bin`, or `~\bin` on
   Windows; the user confirms it).
4. Tell the user to open their agent **in the new folder** and say "continue init", then stop. The new repo
   has its own hooks and instructions; this session does not.

## 5. Repos

1. **Find candidates, with consent first**: "May I look around your home folder for repos and project
   folders? I only list names and paths." If yes, look (two levels deep, skipping caches, `node_modules`,
   `Library`, `AppData`) for git repos, folders holding a `.obsidian` folder (a notes vault), and compose or
   infrastructure folders (`compose.yml`, `docker-compose.yml`, `*.tf`). Pick the likely ones for the kind of
   work from step 2.
2. **Ask which to add** (multiple choice from the candidates, plus "another path"), and a few words on each.
3. **Explore each one briefly**: a subagent per repo when there are several. Read the README, `AGENTS.md` or
   `CLAUDE.md`, its own skills, manifests (`package.json`, `pyproject.toml`, `go.mod`, compose files,
   `Makefile`), how it runs or deploys, and `git status` (how much is uncommitted). Look for what must not be
   touched casually: `.env` files, data or volume folders, secrets, databases, generated state.
4. **Not a git repo?** Recommend `git init` there so changes can be reviewed and undone; the user decides.
5. **User-level skills that belong to one repo** (a skill only about that repo's tool, found in
   `~/.agents/skills` and the like): offer to move each into that repo's `.agents/skills/`, where it takes
   precedence automatically. That is a change in that repo, made only if the user agrees.
6. **Draft each entry** and show it: `path:`, an `about:` of one or two lines saying what requests belong
   there (routing reads this), and `protect:`. Let the user correct it, write `repos.yaml`, and run
   `wh repos render`.

**`path:` or `url:`?** A folder the user already works in (dotfiles, a notes vault, a home server's stacks) is
a `path:` entry, worked on in place. A service repo they only clone to work on is better as a `url:` entry:
wheelhouse mirrors it, keeps a standing worktree at the default branch for reading, and makes a worktree per
change (`wh wt new`), so the agent never touches their own clone. For a `url:` entry also ask for `install:`
(e.g. `bun install`) and, when the repo needs another identity than their global git one, `identity:`. Then
`wh repos sync <name>` clones it (say how big it may be first).

## 6. Tools

Look first, then ask. Check which CLIs are on PATH (`gh`, `glab`, `az`, `acli`, `docker`, `kubectl`, `gcx`,
`browse`, ...), which MCP servers the harness has (`wh doctor` lists them), and the user-level skills. Then go
through the capabilities that fit the kind of work, one question each, skipping the rest:

chat · tracker · docs · code host · telemetry · alerts · notes

For each, record the tool (e.g. "Microsoft Teams", "GitHub Issues", "Grafana Loki") in `MANUAL.md`'s front
matter under `tools:`, and note whether it is already reachable. Do not connect anything here: say which ones
are not reachable yet and that the `wheelhouse` skill's context audit can connect them afterwards.

## 7. Working with you

> How should I work with you? **(defaults in bold)**

- Before changing things: **ask for anything that changes a running system; just do edits I can review** /
  always ask / just do it.
- Detail: **short answers, details on request** / thorough by default.
- "Done" means: **checked with the repo's own tooling, and committed when you say so** / your own words.
- Anything never to do?

## 8. The manual

Write `MANUAL.md` from everything above, section by section, showing each draft for edits:

- **In short**: three to six lines a stranger would need first (it goes into every brief).
- solo: what this is (machines, what runs where), how changes go in, what is precious and how it is backed
  up, accounts and tools, working with me.
- team: the team and what it owns, how code ships, communication (which channel is for what), on call,
  knowledge and planning, telemetry, glossary, working with us. For a team, interview the person about
  each with the `grilling` skill's discipline: one question at a time, concrete answers.

Leave a section out rather than filling it with guesses.

## 9. Privacy

Ask once: are there names that must never appear in records (people, customers, private projects)? Put them
under `privacy.never_mention` in `config.yaml`, or in `config.local.yaml` when the names are themselves
private. The autosave scan holds back any record that mentions one. For a team, also set
`privacy.internal_domains`.

## 10. Publishing

> Should anyone read these records and reports as a website? **(solo: no, preview locally; team: ask)**

- **No, preview locally** (recommended for one person): `site.host: none`. `wh site serve` shows a local site
  of the records any time (`--private` includes private ones), nothing leaves the machine.
- **GitHub Pages**: shared records are published as a site on every push of the records branch. Say plainly
  who can see it: on GitHub Free, Pro and Team **a Pages site is public**, even from a private repo; only
  GitHub Enterprise Cloud can make it private to the organisation. Recommend it only when that is fine, or the
  repo and records are meant to be public. Then: `site.host: github-pages` in `config.yaml`,
  `wh site setup --host github-pages` (it writes the deploy workflow on the records branch), and the user sets
  the repo's Pages source to "GitHub Actions" in its settings.
- **Another host** (an internal server, a bucket, Cloudflare Pages or Netlify with access control):
  `site.host: static`; `wh site build --out <folder>` writes a static folder to upload.

Private records are never part of a published site. Write the choice to `config.yaml`; it can change later
(the `wheelhouse` skill).

## 11. Finish

1. `wh doctor` until it has no failures; explain any warnings left and offer `wh doctor --fix`.
2. Commit the ops repo (`git add -A` is fine here: this repo is not a `path:` repo; records are on their own
   branch and not part of it).
3. Ask whether to push it to a remote (for a team: required); if yes, the user creates the empty repo and
   names the URL, and the push is confirmed in the harness. Then `wh record push` creates the `records` branch
   there with whatever is shared.
4. In team mode, ask for the user's handle (default: their git name as lowercase-with-dashes) and write it
   to `config.local.yaml` as `me.handle`.
5. Tell the user to restart the agent so the hooks load (the brief lists their repos and the manual's "In
   short"), that `wh ui` shows everything at a glance, and that `wh status` lists every checkout.
6. If they have something in mind already, start it: a question is `investigate`, a change is `workstream`.
