---
# The tools this team uses, by capability. Doctor compares them with what is connected, and the wheelhouse
# skill's context audit suggests how to connect the rest. Leave out what you do not use.
tools:
  chat:
  tracker:
  docs:
  code-host:
  telemetry:
  alerts:
---

# Operating manual

How this team works, for any agent session that starts here. The init skill writes the first version with
the team; keep it current like a plan. "In short" goes into every session's brief, so keep it to a few
lines.

## In short

(to fill in)

## The team

What the team is for and owns (the repos are in `repos.yaml`), who is on it and their roles, and the
neighbouring teams with what they own.

## Service map

Which repo answers for which service, so a question about a service finds its repo without knowing the code.
One row per service; the repo column names a repo from `repos.yaml`. Leave the section out when the repo names
are the service names.

| Service           | What it is                    | Repo |
| ----------------- | ----------------------------- | ---- |
| (example) gearbox | the API gateway the app calls | api  |

## How code ships

Environments, how a change is promoted, the release cadence, and what blocks a release.

## Communication

Which channel is for what, where alerts land, how incidents run, and who to escalate to.

## On call

The rotation, the handover, and the first steps for the common alerts.

## Knowledge and planning

Where documents live (spaces, folders), and how work is tracked (projects, boards, labels).

## Telemetry

Where logs, metrics, traces and errors are, which store answers which question, and the service names in each.

## Glossary

Internal names an outsider would not know.

## Working with us

How much to ask before acting, how much detail to give, what "done" means, and what never to do.
