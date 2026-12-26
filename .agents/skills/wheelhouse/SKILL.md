---
name: wheelhouse
description: How wheelhouse works and how to grow this ops repo the right way - what each file is for, why a guard rail or autosave did something, and where a new thing belongs (telemetry, a tracker, chat, docs, a guard rail, a local skill, a doctor check) so it fits and survives upgrades. Also runs the context audit, which suggests how to connect the tools MANUAL.md lists (MCP server, CLI, folder, or the browser). Use for "how does wheelhouse work", "why was this refused", "add telemetry", "connect Teams/Jira/Slack", "make a skill for X", "where should this go", "get better context", "what can I connect". Not for the user's own work (investigate, workstream) or a broken setup (setup).
---

# wheelhouse

Two jobs: answer questions about wheelhouse itself, and help the user extend their ops repo so the addition
fits. Facts live in `docs/reference/` (shipped with the kernel); read the one that matches before answering,
and cite it.

| Question                                                                     | Read                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| What does this command or flag do?                                           | `docs/reference/commands.md`                                       |
| What is this file, and is it mine or the kernel's?                           | `docs/reference/files.md`                                          |
| A setting in config.yaml or ops.yaml                                         | `docs/reference/config.md`                                         |
| repos.yaml, `path:`, `url:` repos, worktrees under `wt/`, `protect:`         | `docs/reference/repos.md`                                          |
| Why a call was refused or asked about; writing a rule                        | `docs/reference/policy.md`, then `wh policy check --command "..."` |
| Records, Hand-offs, tidy, the records branch, sharing and publishing records | `docs/reference/records.md`                                        |
| The site of records: preview, publish, hosts and who can see it              | `docs/reference/site.md`, `docs/guide/publishing.md`               |
| Reports: layout, MDX, data checks, building                                  | `docs/reference/reports.md` (making one: the `report` skill)       |
| Signals and the improve loop                                                 | `docs/reference/signals.md`                                        |
| What the hooks add to a session                                              | `docs/reference/hooks.md`                                          |
| Running in a throwaway container per conversation (a chat bot's sandbox)     | `docs/reference/sandbox.md`                                        |
| Skill locations, precedence, skills.yaml, `metadata.wheelhouse`              | `docs/reference/skills.md`                                         |

## Extending the ops repo

Before adding anything, read [references/extending.md](references/extending.md): it says where each kind of
addition goes, and the checklist every addition follows. Then:

- **A capability across repos** (telemetry, tracker, chat, docs, alerts): [references/connectors.md](references/connectors.md).
- **A skill of the user's own**: [references/writing-skills.md](references/writing-skills.md).
- **"What can I connect?" / "get better context"**: run the context audit, [references/context.md](references/context.md).
- **Something not working**: [references/troubleshooting.md](references/troubleshooting.md), and the `setup` skill.

Any addition that takes more than one sitting is a workstream (`wh record new workstream ...`), so the next
session can pick it up.

## Rules that do not bend

- **Kernel files stay as shipped** where possible. `wh ops drift` lists the ones edited here; an edit is
  allowed (the guard asks) but upgrades then have to merge it. Prefer config, `policy/local.yaml`, the `local`
  block of `AGENTS.md`, or a skill of the user's own. A fix every ops repo would want belongs upstream in
  wheelhouse (`upstream` route in `wh signal top`).
- **No secrets in the repo**: a credential lives in the tool's own login, the OS keychain, or a file outside
  the repo readable only by the user. Config refuses token-shaped values; autosave holds back records with one.
- **The repo decides craft, the ops repo decides safety**: never weaken a locked guard rail to make an
  addition work; add a narrower rule or ask the user to do the step.
- **Writes that leave the machine** (posting, pushing, changing another system) are confirmed in the harness
  each time; a new connector's write commands get an `ask` rule in `policy/local.yaml`.
