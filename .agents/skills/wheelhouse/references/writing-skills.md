# Writing a skill of your own

A skill is a folder with a `SKILL.md`: front matter that says when to use it, and the steps. Skills of your
own go in `.agents/skills/<name>/` in the ops repo (`.claude/skills` links there for Claude Code). The kernel
never overwrites them, and doctor tracks them.

To build one, follow the `write-a-skill` skill (a default in `skills.yaml`): what it covers, its `SKILL.md`, the
files it bundles, a review. For the writing itself, follow `writing-for-agents` (also a default): what makes an
agent take the same process every run. This page covers only where a skill goes in an ops repo and what wheelhouse
reads from it.

## Where it belongs

- About one repo's code or tool: in **that repo's** `.agents/skills/`. It wins there over anything in the ops
  repo.
- Across repos, or about how this setup runs: in the ops repo.
- From someone else's git repo, or printed by a tool: an entry in `skills.yaml`, not a copy.

## Front matter

```yaml
---
name: backup-check # the folder name, lowercase with dashes
description: Check last night's backups for the home server - which jobs ran, sizes, failures. Use when the user asks "did backups run", "backup status", or before changing storage. Not for restoring (ask first).
metadata:
  wheelhouse:
    provides: backups # optional: a capability, matched against MANUAL.md tools
    requires: [bin:restic] # bin:, mcp:, config:, env:, file:
    check: restic version # a read-only command doctor runs (10 s limit)
---
```

The description decides when an agent picks the skill: say what it does, the phrases that should trigger it,
and what it is not for. Keep it to one paragraph.

## The body

- Orchestration only: numbered steps, each saying what to run or read and what to do with the result. Detail
  goes in `references/<topic>.md`, read at the step that needs it.
- Commands with literal arguments; free text goes into files, not command lines.
- Say what needs the user's yes (anything that changes a running system or leaves the machine).
- End with what the user should see: the answer, the evidence, the Hand-off line.
- Scripts live in the skill's `scripts/` folder. Use Bun (`bun scripts/x.ts`), so they run on macOS, Linux
  and Windows; read-only unless the skill is about changing something.

## After writing it

`wh doctor` (front matter, requirements, check), a row in the `local` block of `AGENTS.md`, and one real run
with the user. When it misfires later, the signals name it (`skill:<name>`), and `improve` routes the fix
here.
