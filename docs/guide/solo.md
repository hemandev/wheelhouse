# Solo: a home server, dotfiles and notes

One person, three folders:

- `~/homeserver`: Docker compose stacks, Home Assistant config, a `data/` folder with volumes.
- `~/dotfiles`: shell config and the list of installed tools.
- `~/notes`: an Obsidian vault.

All three are worked on in place: wheelhouse never moves, cleans or resets them.

## repos.yaml

```yaml
repos:
  homeserver:
    path: ~/homeserver
    about: >-
      Docker compose stacks, Home Assistant config and backups for the home server (media, DNS, monitoring).
    protect: [data/, .env, secrets/, backups/]
  dotfiles:
    path: ~/dotfiles
    about: Machine setup - shell, editor, installed tools and fonts. Every installed tool is tracked here.
    protect: [ssh/]
  notes:
    path: ~/notes
    about: Personal notes vault - journal, project notes, reading notes, home server runbook.
    protect: [.obsidian/]
```

- **`about`** is what routing reads. Use the words you say when you ask: "backup", "Home Assistant",
  "install", "journal". A request mentioning "the backup job" lands on `homeserver`.
- **`protect`** lists what must not be changed casually. The agent can read these paths, but asks (stating
  what changes and why) before writing to them or running a command that modifies them. Patterns are
  gitignore-style: `data/` is any `data` folder and everything under it ([reference/repos.md](../reference/repos.md#protect)).

After editing, `wh repos render` refreshes the table in `AGENTS.md`, and `wh doctor` checks each path exists, is
a git repo, and has an `about` line. A folder that is not a git repo still works, but doctor warns: changes
there cannot be reviewed or undone.

## MANUAL.md

The init skill writes it with you. An excerpt:

```markdown
---
tools:
  notes: Obsidian
  code-host: GitHub
  telemetry: Grafana + Loki on the home server
  alerts: ntfy
---

# Operating manual

## In short

One home server (Debian, hostname `nas`) runs everything in Docker compose from ~/homeserver.
Data lives in ~/homeserver/data and is backed up nightly with restic to the NAS; never touch data/ without asking.
Dotfiles are applied with `make install`; every tool I install goes in ~/dotfiles/Brewfile.
Notes are plain Markdown in ~/notes; the runbook is notes/homeserver/runbook.md.

## How changes go in

Edit the compose file, `docker compose config -q`, then `docker compose up -d <service>`. Never restart
everything at once. No maintenance between 18:00 and 23:00 (the family watches TV).

## Working with me

Ask before anything that changes a running service; just do edits I can review. Short answers, details on
request. "Done" means checked with the repo's own tooling and committed when I say so.
```

"In short" goes into every brief. Keep it to a few lines a stranger would need first. Doctor warns while it is
still `(to fill in)`.

## A doctor check of your own

`config.yaml`:

```yaml
checks:
  - id: compose-valid
    run: docker compose -f ~/homeserver/compose.yml config -q
    fix: Run it yourself to see what is wrong with the compose file.
```

`wh doctor` runs it (10-second limit) and reports a failure with your fix line.

## A guard rail of your own

`policy/local.yaml`:

```yaml
rules:
  - id: restart-all
    decision: ask
    on: shell
    command: '\bdocker\s+compose\b[^;&|\n]*\b(?:restart|up)\b(?![^;&|\n]*\s\w)'
    reason: This restarts every service. Name the service instead, or say why all of them.
```

Test it with `wh policy check --command "docker compose up -d" --cwd ~/homeserver`. The kernel already asks
before `docker compose down`, volume removal and pruning (rule `container-destroy`).

## What a week looks like

- Monday: "Why did the backup fail?" An investigation, `backup-fails`, two sessions; the cause was a stale NAS
  mount.
- Tuesday: "Add a mount check before the backup." A workstream that builds on the investigation, with a plan,
  a change in `~/homeserver`, committed by name after you agree.
- Thursday: "Install ripgrep and track it." Routed to `dotfiles`; quick, no record needed.
- Two weeks later the brief says the workstream went quiet; "tidy my records" suggests closing it, since every
  plan item is ticked.
