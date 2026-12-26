# Where does it go?

| You want to add                                                            | It goes in                                                                                      | Not in                               |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| How one repo's tool or code is worked on                                   | that repo's own `.agents/skills/` (it wins there automatically)                                 | the ops repo                         |
| A capability used across repos (telemetry, tracker, chat, docs, alerts)    | a skill of your own: `.agents/skills/<name>/`, with any scripts inside that folder (`scripts/`) | `src/` (kernel)                      |
| A third-party skill from a git repo, or one a tool prints (`<tool> skill`)   | an entry in `skills.yaml`, then `wh skills sync`                                                | a hand-copied folder                 |
| A safety rule (ask before X, never Y)                                      | `policy/local.yaml`, tested with `wh policy check`                                              | `policy/kernel.yaml` (kernel)        |
| A setting                                                                  | `config.yaml` (shared) or `config.local.yaml` (just you)                                        | a script                             |
| A check that something still works                                         | `checks:` in `config.yaml`, or `metadata.wheelhouse.check` in the skill                         | nowhere: an unchecked connector rots |
| A credential                                                               | the tool's own login, the OS keychain, or a file outside the repo (mode 600)                    | anywhere in the repo                 |
| An instruction for every session                                           | the `local` block of `AGENTS.md`                                                                | elsewhere in `AGENTS.md` (kernel)    |
| How the setup or team works                                                | `MANUAL.md`                                                                                     | `AGENTS.md`                          |
| A repo to steer                                                            | `repos.yaml`, then `wh repos render`                                                            | `AGENTS.md` by hand                  |
| Something every ops repo would want                                        | a proposal to wheelhouse (an issue or PR on the template)                                       | a local edit to a kernel file        |

## The checklist for any addition

1. **A record**: a workstream when it spans sessions (`wh record new workstream <slug> --title "..."`).
2. **The smallest shape**: config before code, a skill before a script, one script before several.
3. **A doctor check**: `metadata.wheelhouse.requires` and `check` in the skill's front matter, or a `checks:`
   entry. Run `wh doctor` and see it pass.
4. **Guard rails for its writes**: an `ask` rule in `policy/local.yaml` for any command that changes something
   outside the machine (`wh policy check --command "<the command>"` must say `ask`).
5. **A smoke test with real data**: run it once with the user watching; save the output (redacted) in the
   record's `evidence/`.
6. **A routing line**: one row in the `local` block of `AGENTS.md` (`| Use | Skill |`) so sessions find it.
7. **MANUAL.md**: mark the tool as connected in the "Accounts and tools" (or "Telemetry", "Communication")
   section.
8. **Commit** when the user agrees. `wh doctor` again.

## How an addition becomes signals

Once it exists, a skill can be named in a signal (`--target skill:<name>`); refusals of its commands show up as
`rule:<id>`. The `improve` skill routes fixes for it to this repo (`local`), not upstream.
