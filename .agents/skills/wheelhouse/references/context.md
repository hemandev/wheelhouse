# The context audit

How much an agent can do depends on what it can read. This audit compares what the user works with against
what sessions here can reach, and suggests the cheapest way to close each gap. It changes nothing on its own.

## 1. Gather

- `MANUAL.md`: the `tools:` front matter, and the sections that mention tools.
- `wh doctor --json`: the `context` section (which listed tools look connected), the `mcp` section (servers
  configured), the skills with `provides:`, and whether browse is installed.
- CLIs on PATH that matter for the listed tools.
- If `tools:` is empty or thin, ask the user what they use for chat, tracking, docs, code hosting, telemetry,
  alerts and notes (one question, multiple choice), and offer to record the answers in MANUAL.md.

## 2. For each tool not yet reachable, suggest the cheapest way in

| Kind                                              | First choice                                                            | Then                         | Fallback              |
| ------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------- | --------------------- |
| Jira, Confluence                                  | Atlassian MCP server                                                    | `acli`                       | browse                |
| GitHub, GitLab, Azure Repos                       | `gh`, `glab`, `az repos` (often already logged in)                      | their MCP servers            | browse                |
| Azure Boards, Linear, GitHub Issues               | `az boards`, Linear MCP, `gh issue`                                     | REST script                  | browse                |
| Microsoft Teams, SharePoint, Outlook              | a Microsoft 365 / Graph MCP server, if their organisation allows it     | `m365` CLI                   | browse                |
| Slack, Discord                                    | the vendor's MCP server                                                 | a read-only bot token script | browse                |
| Notion, Google Docs                               | the vendor's MCP server                                                 | `gog` and similar CLIs       | browse                |
| Grafana, Loki, Prometheus, Datadog, Kusto, Sentry | the vendor's MCP server or CLI behind a bounded wrapper (connectors.md) | REST script                  | browse for dashboards |
| PagerDuty, Opsgenie, Alertmanager                 | MCP server or CLI, read-only                                            | REST script                  | browse                |
| Notes (Obsidian, plain Markdown)                  | add the folder as a `path:` repo                                        | an MCP server for the app    | —                     |
| Anything with only a web UI                       | browse                                                                  | —                            | —                     |

Also look beyond tools: a repo the user often mentions but that is not in `repos.yaml`; a glossary of internal
names missing from MANUAL.md; a recurring question with no record or cookbook entry.

## 3. Rank and present

One table, best payoff first: the gap, the suggested way in, the effort (minutes, an hour, more), and what it
unlocks ("ask about open tickets", "error rates per service"). Mark anything that needs the user's organisation
to approve (company MCP servers, bot tokens): it is their call to ask.

## 4. Act on what the user picks

Each pick follows [connectors.md](connectors.md) (or adds a `path:` repo through the init skill's repo step).
Afterwards, update MANUAL.md, run `wh doctor`, and check the `context` line counts it.
