---
# The tools this setup uses, by capability. Doctor compares them with what is connected, and the wheelhouse
# skill's context audit suggests how to connect the rest. Leave out what you do not use.
tools:
  notes:
  chat:
  tracker:
  code-host:
  telemetry:
  alerts:
---

# Operating manual

What this setup is and how it runs, for any agent session that starts here. The init skill writes the first
version with you; keep it current like a plan. "In short" goes into every session's brief, so keep it to a
few lines.

## In short

(to fill in)

## What this is

The machines, what runs where, and what each repo in `repos.yaml` is for.

## Service map

Which repo answers for which service, so a question about a service finds its repo without knowing the code.
One row per service; the repo column names a repo from `repos.yaml`. Leave the section out when the repo names
are the service names.

| Service       | What it is                      | Repo       |
| ------------- | ------------------------------- | ---------- |
| (example) dns | the resolver every machine uses | homeserver |

## How changes go in

How a change is made, tried and rolled back. When maintenance is fine, and when it is not.

## What is precious

Data that cannot be lost, where it lives, and how it is backed up. Paths listed under `protect:` in
`repos.yaml`.

## Accounts and tools

The services and tools in use, and how the agent reaches each (an MCP server, a CLI, a folder, the browser).

## Working with me

How much to ask before acting, how much detail to give, what "done" means, and anything else about how you
like to work.
