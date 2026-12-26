# 10. An operating manual in every ops repo

Date: 2026-11-14 · Status: accepted

Each ops repo has a `MANUAL.md`, seeded from a solo or team template and written with the user by the `init`
skill. It says what the setup is and how it runs: for one person, the machines, how changes go in, what is
precious, accounts and tools, and "Working with me"; for a team, what it owns, how code ships, communication,
on call, knowledge and planning, telemetry, a glossary, and "Working with us".

- **"In short" goes into every brief** (up to 12 lines), so every session starts knowing the essentials
  without reading the whole file. The rest is read when a question touches how things run.
- **Tools are listed by capability** in the front matter (`chat`, `tracker`, `docs`, `code-host`,
  `telemetry`, `alerts`, `notes`), not by product. Doctor compares the list with what is connected (MCP
  servers, CLIs, skills that declare `provides:`), and the `wheelhouse` skill's context audit suggests how to
  connect the rest.
- It is the user's file: seeded once, never touched by upgrades. The agent proposes edits when it learns
  something that contradicts it; the user decides.

## Why

`AGENTS.md` says how wheelhouse behaves; it is kernel and the same everywhere. What differs between people and
teams (how much to ask before acting, which store answers which question, what never to do) had no home, and
agents re-asked it every session. Capabilities, rather than product names, let skills and doctor reason about
"the tracker" whatever product fills that role.

## Consequences

- Doctor warns while "In short" is missing or still a placeholder, and the brief offers the init skill's
  manual step once.
- The team manual replaces the separate `TEAM.md` the earlier plan described.
