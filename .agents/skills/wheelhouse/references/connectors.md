# Connecting a capability

A connector is a skill of the user's own that lets any session use one capability: read the tracker, search
the docs, read a chat channel, query telemetry. The same steps work for every vendor.

## 1. Interview

With the `grilling` skill's discipline, one question at a time:

- Which tool (MANUAL.md's `tools:` may already say), and which account or workspace?
- The five questions they ask it most often ("errors for service X in the last hour", "my open tickets",
  "what did #incidents say today").
- What is sensitive in it (customer data, personal data), and what must never be written.

## 2. Find the way in, in this order

1. **An MCP server the harness already has** (`wh doctor` lists them). Nothing to build: write the skill around
   its tools.
2. **An official MCP server** the user can add (Atlassian for Jira and Confluence, GitHub, Notion, Slack,
   Microsoft 365 for Teams, SharePoint and Outlook, Grafana, Sentry). Adding it to the harness config is the
   user's step: show what to add.
3. **The vendor's CLI** (`gh`, `glab`, `az boards`, `acli`, `gcx`, `kubectl`, `logcli`).
4. **A small read-only script** over the vendor's REST API, inside the skill's `scripts/` folder, using Bun.
5. **browse**, for anything that only has a web UI: it drives the user's real, logged-in browser. Slow and
   interactive, but it works for nearly everything.

## 3. Authentication

The user logs in with the tool's own command or the harness's MCP setup. The agent never sees, prints or
stores the value, and never asks for it in chat. A token the script needs is read from the tool's own
config, an environment variable the user sets, or a file outside the repo; the script names where.

## 4. A bounded read wrapper (scripts only)

For a CLI or API with free-form queries (telemetry above all), write one script that is the only way the agent
queries it:

- **read-only**: refuse anything that is not a read (for SQL-like stores: one `SELECT`/`WITH`, no DDL);
- **bounded**: require a time range, cap rows (e.g. 500), cap time;
- **redacted by default**: email addresses, phone numbers and the never-mention terms replaced; a `--raw` flag
  only for local use, never with `--save`;
- **saves evidence**: `--save <record>/evidence/<name>` writes the output where the record can link it.

Then add a rule in `policy/local.yaml` that asks before the CLI is called around the wrapper, so the bounds
cannot be skipped by accident.

## 5. A cookbook

In the skill's `SKILL.md` (or `references/cookbook.md`): 5 to 10 queries for the questions from step 1, each
run once against real data and checked with the user. For telemetry: error rate per service, latency, the logs
of one trace or request, recent deploys, what changed around a time. Name which store answers which question
when there are several.

## 6. Wire it in

Front matter of the new skill:

```yaml
---
name: telemetry
description: Query logs, metrics and traces for <the user's services> - error rates, latency, a trace's logs. Use when ... Not for ...
metadata:
  wheelhouse:
    provides: telemetry
    requires: [bin:logcli, config:telemetry.endpoint]
    check: logcli --version
---
```

- `provides:` matches the capability name in MANUAL.md's `tools:`, so doctor's context check counts it.
- `requires:` and `check:` are what doctor verifies (`bin:`, `mcp:`, `config:`, `env:`, `file:`).
- Settings (endpoints, dataset names, service name mappings) go in `config.yaml` under the skill's name.
- Add the routing row to the `local` block of `AGENTS.md`, an `ask` rule for write commands, and run
  `wh doctor`.

## Worked example: telemetry for a home server

Loki and Prometheus in compose. Way in: `logcli` and `promtool`, or the Grafana MCP server if Grafana runs.
Wrapper: `scripts/q.ts` taking `--logql` or `--promql`, `--since 1h` (required, max 7d), `--limit 500`.
Cookbook: "container restarts today", "errors from jellyfin in the last hour", "disk usage trend this week".
Check: `logcli --version` plus a `checks:` entry that queries `up` once.
