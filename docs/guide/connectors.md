# Connectors

A connector lets the agent reach one of your tools: logs and metrics, the tracker, chat, docs. wheelhouse ships
no connectors. It gives you a pattern, organised by **capability** (what you need), not by product, so the same
steps work for Grafana or Datadog, Jira or GitHub Issues, Slack or Teams.

`MANUAL.md` lists your tools by capability in its front matter:

```yaml
tools:
  telemetry: Grafana Loki
  tracker: GitHub Issues
  chat: Slack
```

`wh doctor`'s context section says which of these are connected. A tool counts as connected when a skill
declares `provides: <capability>`, an MCP server or CLI usually used for it is present, or an MCP server's name
contains the capability. The `wheelhouse` skill's **context audit** suggests a way to connect each of the rest.

## The pattern

1. **Detect what exists.** Prefer, in order: an MCP server the harness already has (`wh doctor` lists them), a
   CLI on your `PATH` (`gh`, `glab`, `az`, `logcli`, `gcx`, ...), a folder (an export, a vault), and last, the
   browser via `browse` for tools with only a web UI.
2. **You authenticate.** Logging in is your step: `gh auth login`, an MCP server's OAuth, the CLI's own login.
   The agent never asks for, prints or stores a credential.
3. **A bounded read wrapper inside the skill folder.** A small script that runs the query with limits (time
   range, row count, timeout) and prints compact output, so one question cannot pull a gigabyte into the
   conversation.
4. **A cookbook tested on real data.** The skill's `SKILL.md` lists the questions people actually ask, each
   with the query that answers it, run once against the real system. Where things live (service names,
   indexes, labels) goes in `MANUAL.md` or `config.yaml`, not hard-coded.
5. **Guard rails.** Reads are free. Anything that writes (post, comment, transition, silence an alert) gets an
   `ask` rule in `policy/local.yaml`, or a `deny` for what should never be done from here. MCP tools whose names
   contain a writing verb are already asked about by the kernel rule `external-write`.
6. **A doctor check.** `requires:` and a read-only `check:` under `metadata.wheelhouse`, so a lapsed login shows
   up in `wh doctor`, not mid-task.
7. **`provides:`** the capability, so doctor's context section counts it as connected.

Build it as a workstream; it usually takes a session or two.

## Worked example: telemetry

The home server runs Grafana with Loki for logs and Prometheus for metrics. `logcli` and `promtool` are
installed and the user has logged in.

```text
.agents/skills/telemetry/
├── SKILL.md
└── scripts/
    └── logs.ts            bounded Loki query: --service, --since (max 24h), --limit (max 500)
```

```markdown
---
name: telemetry
description: Logs and metrics for the home server's services - which store answers which question, and tested
  queries. Use for "check the logs", "error rate of X", "why is X slow", "what happened at 3am". Not for
  changing dashboards or alert rules.
metadata:
  wheelhouse:
    provides: telemetry
    requires: [bin:logcli, config:telemetry.loki_url]
    check: logcli labels --quiet job
---

# telemetry

Which store answers which question:

| Question                | Store      | How                                                                   |
| ----------------------- | ---------- | --------------------------------------------------------------------- |
| What did service X log? | Loki       | `bun .agents/skills/telemetry/scripts/logs.ts --service X --since 1h` |
| Error rate over time    | Prometheus | the queries below                                                     |

## Cookbook

Tested against the real server on 2026-11-14.

- Errors in the last hour, one service: ...
- Restarts per container today: ...

## Rules

- Never more than 24 hours or 500 lines in one query; narrow first.
- Read only. Dashboards and alert rules are changed by the user in Grafana.
```

`config.yaml`:

```yaml
telemetry:
  loki_url: http://nas:3100
```

Then:

- `wh doctor` shows `telemetry has what it needs`, and the context section counts `telemetry` as connected.
- A `checks:` entry is not needed: the skill's own `check:` covers it.
- Run every cookbook query once, read the output, fix what was wrong, and note the date.

## Other capabilities, briefly

| Capability | Usual routes                                  | Writes to guard                     |
| ---------- | --------------------------------------------- | ----------------------------------- |
| tracker    | MCP server, `gh`, `glab`, `az boards`, `acli` | create, comment, transition, assign |
| chat       | MCP server, a CLI, `browse`                   | post, reply, react                  |
| docs       | MCP server, a synced folder, `browse`         | create, edit, publish               |
| code-host  | `gh`, `glab`, `az repos`                      | push, merge, approve, comment       |
| alerts     | MCP server, a CLI                             | acknowledge, silence, resolve       |
| notes      | a `path:` repo for the vault                  | edits are local and reviewed in git |
