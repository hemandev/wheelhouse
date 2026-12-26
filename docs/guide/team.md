# Team mode

Team mode is for a group that shares services, releases and on-call: one ops repo on a shared remote, cloned
by each person, with the team's manual, records shared between people, and stricter privacy.

## What works

| Feature         | In team mode                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create          | `wh ops new <folder> --mode team` (or pick "a team" in `init`); `ops.yaml` says `mode: team`                                                                                                 |
| Manual          | `MANUAL.md` is seeded from the team template (sections below)                                                                                                                                |
| Records         | on their own branch, mounted at `records/`; **private until shared** (`share: false` for new records), shared ones published after each turn ([records.md](../reference/records.md#sharing)) |
| The brief       | your open records and teammates' open records, listed apart, with who worked on each                                                                                                         |
| Privacy         | autosave and publishing always check records for email addresses outside `privacy.internal_domains`                                                                                          |
| Everything else | as solo: routing, guard rails, signals, doctor, upgrades, `wh ui`                                                                                                                            |

## Setting it up

1. One person creates the ops repo (`init`, choosing a team), commits it and pushes the default branch to a
   shared remote. The first `wh record push` creates the `records` branch there.
2. Everyone else clones it, opens their agent in it and says "continue init" (or runs `wh doctor --fix`): that
   mounts `records/` from `origin/records`, installs the skills, and asks for their **handle** (`me.handle` in
   `config.local.yaml`), the name their session files carry.

## Working together

- A new record is private: only on the machine it was written on. "Share it" (`wh record share <slug>`)
  publishes it with its sessions and evidence; after that every change to it is published at the end of each
  turn, by whoever works on it. One person can turn that off for themselves with `records.autopush: false`.
- At session start your agent also brings the ops repo itself up to date, in the background: on the branch it
  follows (`ops.follow`, default the remote's default branch) and with no changes to tracked files, it
  fast-forwards to the remote's, so merged skills, hooks and config reach everyone ([hooks.md](../reference/hooks.md#session-start)).
  To try a feature branch, check it out and set `ops.follow` to it in `config.local.yaml`.
- At session start your agent pulls what others published, in the background. The brief lists teammates' open
  records apart; "continue <slug>" takes one over, in a session file with your name (`NN-<you>-<angle>.md`),
  so two people never write the same file.
- Main files (`investigation.md`, `plan.md`) are shared. When two people change the same lines, the next
  publish stops on a conflict; the brief says so and the agent resolves it like any rebase, showing you the
  result.
- A plain `git push` from `records/` is refused, because it would publish private records too.

## The team manual

`MANUAL.md` in team mode has these sections. Leave out what does not apply rather than guessing.

| Section                | What goes in                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| In short               | three to six lines a newcomer needs first; goes into every brief                                     |
| The team               | what the team owns (the repos are in `repos.yaml`), who is on it and their roles, neighbouring teams |
| How code ships         | environments, how a change is promoted, release cadence, what blocks a release                       |
| Communication          | which channel is for what, where alerts land, how incidents run, who to escalate to                  |
| On call                | the rotation, the handover, first steps for common alerts                                            |
| Knowledge and planning | where documents live, how work is tracked                                                            |
| Telemetry              | where logs, metrics, traces and errors are, which store answers which question, service names        |
| Glossary               | internal names an outsider would not know                                                            |
| Working with us        | how much to ask before acting, how much detail, what "done" means, what never to do                  |

Front matter lists the tools by capability (`chat`, `tracker`, `docs`, `code-host`, `telemetry`, `alerts`).
`wh doctor` compares them with what is connected; the `wheelhouse` skill's context audit suggests how to
connect the rest ([connectors.md](connectors.md)).

## Privacy

```yaml
# config.yaml
privacy:
  internal_domains: [example.com]
  never_mention: [big-customer, project-nightjar]
```

- `internal_domains`: email addresses at these domains (and their subdomains) may appear in records; any other
  address holds the record back at autosave. In team mode the check is on even when the list is empty, so
  every address outside GitHub's `users.noreply.github.com` is held back until you set it.
- `never_mention`: customers, people, private project names. A record that mentions one is held back;
  signals replace them with `[redacted]`.
- Names that are themselves confidential go in `config.local.yaml` (gitignored) instead.

`wh scan records` checks existing records against the same rules (the email check only when
`internal_domains` is set).

## Guard rails for a team

The kernel rules already ask before pushes and refuse force-pushes, `--no-verify` and remote branch deletion.
Teams often add rules for their own systems in `policy/local.yaml`, for example:

```yaml
rules:
  - id: prod-kubectl
    decision: ask
    on: shell
    command: '\bkubectl\b[^;&|\n]*--context[= ](?:\S*prod)'
    reason: This talks to the production cluster. Say what it reads or changes.
```

See [reference/policy.md](../reference/policy.md).
