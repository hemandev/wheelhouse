# Extending your ops repo

Everything you add should go where it fits, so it keeps working, survives upgrades, and is checked by doctor.
The `wheelhouse` skill follows this guide when you ask the agent to add something ("add telemetry", "make a
skill for X", "where should this go").

## Where things go

| You want                                                        | Put it in                                                                                         | Why there                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| How to work in one repo (its build, tests, deploy)              | that repo's `AGENTS.md` or `.agents/skills/`                                                      | the repo decides craft; it also helps anyone working there without wheelhouse               |
| A capability across repos (telemetry, tracker, chat, docs)      | a local skill in the ops repo: `.agents/skills/<name>/`, with its scripts inside the skill folder | one place, pinned in your ops repo, found by every session ([connectors.md](connectors.md)) |
| A procedure only you use (a weekly review, a release checklist) | a local skill in the ops repo                                                                     | yours, versioned with your records                                                          |
| A setting (a URL, a cluster name, a list of names)              | `config.yaml`, or `config.local.yaml` when private to this machine                                | skills read it; doctor can require it (`config:<key>`)                                      |
| A secret                                                        | the tool's own login, the OS keychain, or a file outside the repo                                 | config refuses token-shaped values; records with one are held back                          |
| Something that must be confirmed or never done                  | `policy/local.yaml`                                                                               | rules are data, tested with `wh policy check`                                               |
| An instruction every session should follow                      | the `local` block of `AGENTS.md`                                                                  | the block survives upgrades                                                                 |
| How your setup runs, how you like to work                       | `MANUAL.md`                                                                                       | read when a question touches how things run; "In short" is in every brief                   |
| A third-party skill                                             | an entry in `skills.yaml`                                                                         | pinned in `skills.lock`, updated on purpose                                                 |
| A fix every ops repo would want                                 | upstream in wheelhouse                                                                            | everyone gets it with `wh ops upgrade`                                                      |
| A check that something still works                              | `checks:` in `config.yaml`, or `metadata.wheelhouse` in the skill                                 | `wh doctor` runs it                                                                         |

Avoid editing kernel files (`src/`, kernel skills, `policy/kernel.yaml`, `docs/reference/`). It works (the
guard asks first) but every upgrade then has to merge your edit. `wh ops drift` lists the ones you changed.

## Checklist for any addition

1. **A workstream record** when it takes more than one sitting:
   `wh record new workstream add-telemetry --title "Add telemetry"`.
2. **A doctor check**, so a broken addition shows up in `wh doctor` instead of in the middle of a task:
   - in the skill's front matter, `metadata.wheelhouse` with `requires:` (`bin:`, `mcp:`, `config:`, `env:`,
     `file:`) and a read-only `check:` command; or
   - a `checks:` entry in `config.yaml` for anything that is not a skill.
3. **Guard rails for write commands.** If the addition can change something outside this machine (post a
   message, update a ticket, restart a service), add an `ask` rule in `policy/local.yaml` for those commands.
   MCP tools with a writing verb in their name are already asked about (`external-write`).
4. **A smoke test with real data.** Run each command the skill documents against the real system once, read
   the output, and fix the skill where it was wrong. A skill tested only on imagined output misleads every
   later session.
5. **A routing line**, so sessions find it: a row in the skills table of the `local` block of `AGENTS.md`, or
   a sharp `description` in the skill's front matter saying when to use it and when not.

## A local skill

```text
.agents/skills/backups/
├── SKILL.md
└── scripts/
    └── last-run.ts        read-only: prints the last backup's status
```

```markdown
---
name: backups
description: Check and explain the home server's restic backups - last run, failures, what is covered. Use for
  "did the backup run", "why did the backup fail", "what is backed up". Not for restoring (ask first).
metadata:
  wheelhouse:
    requires: [bin:restic, config:backups.repository]
    check: restic version
---

# backups

1. `bun .agents/skills/backups/scripts/last-run.ts` prints the last run and its exit status.
   ...
```

Keep scripts inside the skill folder, so the skill moves as one piece and an upgrade never touches it. Write
them in TypeScript for Bun (it is already installed) or as plain commands; pass arguments as lists, not shell
strings, if they spawn programs.

## When a repo already has a skill

A repo's own skills take precedence inside that repo. If you find a user-level skill (in `~/.agents/skills`
or similar) that is only about one repo's tool, move it into that repo's `.agents/skills/`; the init skill
offers this. If the same skill exists both in the ops repo and at user level, doctor warns: keep one copy.
