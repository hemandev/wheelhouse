# 11. Records on their own branch, private until shared

Date: 2026-11-14 · Status: accepted · Supersedes [0006](0006-solo-records-on-main.md) for new ops repos

Records live on an orphan branch, `records`, mounted at `records/` with `git worktree add`. The default
branch keeps the kernel, config, skills and manual; `.gitignore` keeps `/records/` out of it. This holds for
solo and team ops repos made from 0.4 on; `wh record migrate` moves an older repo's records off `main`, keeping
their history.

- **Private until shared.** A record's main file has `share: true|false`. New records start private in team
  mode and shared in solo mode (`records.share_new` changes it). Autosave commits every record locally; only
  shared ones ever leave the machine. `wh record share <slug>` makes one shared, and a published record
  cannot go private again.
- **Publishing only what is shared.** `wh record push` fetches, rebases the local branch on `origin/records`,
  then builds one commit on top of `origin/records` holding exactly the shared record folders (plus `signals/`
  and the site's files under `.github/`), pushes it without force (retrying when someone pushed in between),
  and rebases the local branch onto it: published commits fall away, private ones stay.
- **Automatic after sharing.** After each turn the stop hook starts `wh record push --auto` in the background
  when shared records changed; sharing was the consent. `records.autopush: false` turns it off for one person.
  At session start a background `wh record pull` brings in teammates' records.
- **Sessions are named `NN-<author>-<angle>.md`**, numbered after the highest existing number, so two people
  starting a session on the same record never write the same file.
- **Visible to search** although git ignores it: a managed `.ignore` re-includes `records/` (and `wt/`) for
  ripgrep and the tools built on it; seeded VS Code and Zed settings do the same for those editors.

## Why

- Records on `main` mix with kernel upgrades and code review, and pushing `main` pushes every record. A
  separate history makes "private until shared" possible and keeps upgrades clean.
- The same repo (not a second records repo) means one clone, one remote and one set of permissions to explain.
- One layout for solo and team: a solo repo can become a team repo without moving anything.
- Building the published commit from folders, instead of pushing the branch, is what lets private commits
  stay local without a second branch per person.

## Consequences

- A fresh clone needs `wh doctor --fix` (or the `setup` skill) to mount `records/` from `origin/records`.
- A plain `git push` inside `records/` would publish private records: a guard rail refuses it.
- Conflicts on a shared main file surface on push as a rebase conflict; the next session resolves it and shows
  the result.
- Harnesses without hooks run `wh record save` and `wh record push` themselves.
