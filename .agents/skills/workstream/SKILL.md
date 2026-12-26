---
name: workstream
description: Deliver a change across sessions with a living plan - in any repo listed in repos.yaml, from a dotfiles tweak to a multi-repo feature with pull requests. Use for "let's build / fix / migrate X", "implement this", "start / continue / take over the <slug> workstream", "where are we on <slug>", "now let's fix it" after an investigation, "raise a PR for X". Not for a question (investigate).
---

# workstream

A workstream is a folder under `records/workstreams/<date>-<slug>/`: `plan.md` (Goal, Plan, Changes, Repos and
branches, Outcome, Follow-ups), `baseline.md` (the Goal and Plan as first agreed, frozen when session 02 starts),
one file per session in `sessions/`, and `evidence/`. Read AGENTS.md's Records section first;
`docs/reference/records.md` has the details.

## 1. Continue or start

- **Status questions** ("where are we on X?"): answer from `plan.md` (done, next), Changes (what moved since the
  baseline) and the latest Hand-off (blockers, what is only on someone's machine). No session needed.
- **Continue** when the brief, the "Possibly related records" note or the user names one: read `plan.md`,
  `baseline.md` if there is one, and the latest Hand-off; say in one line which workstream you are continuing
  (and, when it is shared, that your changes publish after each turn); then
  `wh record session <slug> --angle "<what this session does>"`. A teammate's workstream is taken over the same
  way: recreate worktrees from the branches in Repos and branches; a branch only on their machine cannot be.
  Every difference between `baseline.md` and the Plan should have a line under Changes; add one for any that
  has not ("reason unknown").
- **New**: agree the goal first; for anything non-trivial, use the `grilling` skill to settle scope and the
  first steps. Then:

  ```sh
  wh record new workstream <slug> --title "<the change>" --summary "<one line>" [--ticket KEY] [--link <investigation>] [--share]
  ```

  The slug says what is being built, in 2 to 5 words. `--link` each investigation it builds on (linked, never
  copied). New records are private in team mode: say so in one line, and that "share it" publishes it.

- Fill the **Goal** with the user in session 01: **Ask** (what is being built or fixed), **Why** (the request,
  ticket or investigation), **Done means** (checkable: tests pass, PR merged, the service answers). Then a first
  **Plan**: a checklist of small, checkable steps. That is what `baseline.md` will freeze.

## 2. Work in the repo

- Read the target repo's `AGENTS.md` and skills first: its conventions, tests, commit and PR format apply, and
  its own workflow skill wins over this one on how the code is done.
- **`url:` repos**: work in a worktree on a branch, never in the standing one:
  `wh wt new <repo>/<slug> --branch <you>/<type>/<short-name> --record <workstream slug>` (the repo's
  CONTRIBUTING may name branches otherwise). Read-only work (a census, a comparison) needs no branch.
- **Folders worked on in place** (`path:` repos) hold other uncommitted work: check `git status` first, stage
  only your files by name, never discard what you did not make. For a larger change, suggest a branch; the user
  decides.
- **Quality is the repo's**: run what it documents (tests, linters, type checks, a dry run) before calling a step
  done; never invent a bar of your own. A change to something running (a service, a machine setting, a
  deployment) needs the user's yes, with how to undo it.
- Data the plan depends on (a census, a benchmark, a comparison) goes in `evidence/`, with the script that made
  it in `evidence/scripts/`; anything you create outside the repo for a test is noted in the session file and
  removed afterwards.

## 3. Push and pull requests

Only once the repo's checks pass, and when the user asked for it or the Plan's step is agreed for this session (a
step being "next" is not enough):

1. Show exactly what will be pushed (branch, commits) or what the pull request will say (title, body, base, draft
   or ready), right before.
2. `wh wt push <repo>/<slug>` (rebases, retries, never forces), or `git push` for a `path:` repo; then the code
   host's CLI for the pull request, following the repo's PR format (default to a draft, with a Validation
   section listing what actually ran). The harness asks the user to confirm each; don't ask again in chat.
3. Record the push and the PR (number, link, draft or ready) in **Repos and branches** and in the session file.

Never force-push, never merge, approve or request changes: those are a person's call in the code host.

## 4. Keep the plan honest

- Tick Plan items as they are done; add one the moment you find it.
- Every other change to the Plan or the Goal (added, dropped, reworded, reordered) is a line under **Changes**:
  `YYYY-MM-DD · session NN · what changed · why`. A dropped item is struck through with the reason, never
  deleted. A change to the Goal or Done means needs the user's yes first; if the goal has moved so far that the
  baseline means nothing, that is a new workstream.
- Keep **Repos and branches** current: one row per repo, with worktree or folder, branch, PR and status.
- At natural pauses, update the session file: **Asked**, **Done** (each change with its evidence: a commit, a
  `path:line`, a command's output), **Checked** (what ran, its result), **Pushed / PR**, **Dead ends**, and the
  **Hand-off**: `Next:`, and `Only on this machine:` (uncommitted files per repo, unpushed branches, worktrees,
  `scratch/` data) or `none`. Check `wh wt list` before writing "none".

The hooks commit records at the end of each turn (and publish shared ones); never commit or push `records/`
yourself.

## 5. Close, only when asked

When the user says it is done, merged, abandoned or to park it (or picks close in a tidy):

1. `wh record pull` (shared records).
2. Fill **Outcome**: what shipped, what did not and why, measured against `baseline.md`. Add **Follow-ups**:
   one line each, with an owner and a ticket when there is one.
3. Run `wh record lint <slug>` and fix what it reports.
4. `wh record status <slug> done --summary "<one sentence>"`, or `paused --note "<what it waits on>"`.
5. If it is still private, ask once whether to share it.
6. Offer to remove the worktrees whose branches are merged (`wh wt rm`, to the trash).

Never close or park on your own. The exception is a setting the user turned on: when the brief says a workstream
**closed automatically** (its pull requests merged, its Plan done), write its Outcome as above, show the user, and
remove `outcome: pending` from its front matter.
