---
name: investigate
description: Find out why something broke or what is going on, with a record the next session can continue - in any repo listed in repos.yaml. Use for "investigate", "why is X broken", "dig into", "what's going on with", "root-cause", "continue the <slug> investigation", "add a session on <angle>", "consolidate", "write the postmortem". Not for making a change (workstream); a quick question needs no record.
---

# investigate

An investigation is a folder under `records/investigations/<date>-<slug>/`: `investigation.md` (Context, Where it
stands, Conclusion, Follow-ups), one file per session in `sessions/`, and `evidence/`. Read AGENTS.md's Records
section first; `docs/reference/records.md` has the details.

## 1. Continue or start

- **Continue** when the brief, the "Possibly related records" note or the user names one: read
  `investigation.md` and the latest session's Hand-off, say in one line which record you are continuing (and,
  when it is shared, that your changes publish after each turn), then add a session:
  `wh record session <slug> --angle "<what this session looks at>"`. A teammate's record is taken over the same
  way, in your own session file. An archived record reopens with the new session; a done one, say so first.
- **A quick question** needs no record: answer it. Once it turns into real digging, open one:

  ```sh
  wh record new investigation <slug> --title "<the symptom>" --summary "<one line>" [--ticket KEY] [--share]
  ```

  The slug describes the symptom, not the suspected cause, in 2 to 5 words. `--ticket` when the work has a
  tracker key. New records are private in team mode: say so in one line, and that "share it" publishes it;
  `--share` only when the user asked for a shared record.

- Fill **Context** at creation: what was reported, when, where, what is affected, links to the ticket or alert.

## 2. Dig

- Route to the repo by its `about` line; read its `AGENTS.md` and skills before touching it. For a `url:` repo,
  read the standing worktree (`wt/<repo>/<default branch>`); to look at a commit, a branch or a pull request,
  `wh wt new <repo>/<slug> --ref <ref>` (or `--pr <n>`) `--record <slug>`. History without a worktree:
  `wh repos log|diff|show|owners|search`.
- A bug that needs reproducing in code: the `diagnosing-bugs` skill, inside that repo. Facts from docs or the
  web: `research`. Logs, metrics, tickets or chat: the connector skills the `local` block of `AGENTS.md` names
  (MANUAL.md says which tool answers what). A site only reachable in the user's browser: `browse`, if installed.
  A source you cannot reach: say what you would check and why.
- Several angles at once (master and a deployed version, logs and code) are separate sessions, one file each;
  never write in another person's session file.
- Reading is free. Changing something to test a theory is not: say what you will change and how it is undone,
  and prefer a copy, a worktree or a branch.

## 3. Evidence

- Every finding carries its evidence: a file in the record's `evidence/` (command or query output, a log excerpt,
  a screenshot, and the script that produced it in `evidence/scripts/`), a permalink, or `path:line` at a named
  commit. Never only in a temp folder.
- Link evidence, don't name it as code: `[df.txt](../evidence/df.txt)` from a session file
  (`wh record evidence <slug> --session` prints the links; `wh record lint --fix` turns `evidence/x` into one).
- Raw data with personal details stays in `scratch/` (gitignored), with only the script in `evidence/scripts/`.
  Files over 5 MB: commit a summary or a sample.

## 4. Explain

Explain plainly, and loop until the user understands it:

1. the cause first, or "not found yet" and the best hypothesis;
2. the chain from cause to symptom, each link with its evidence;
3. how sure you are, and what would make you surer;
4. what does not fit yet;
5. what is worth doing next.

## 5. Write it down as you go

At natural pauses, for a reader who wasn't there:

- the session file: **Asked**, **Checked and found** (each finding linked to its evidence), **Dead ends** when
  there were any, and the **Hand-off**: `Next:` the next step, and `Only on this machine:` uncommitted changes,
  worktrees with local commits, `scratch/` data, or `none`;
- `investigation.md`: rewrite **Where it stands** in a few lines. Don't touch the Conclusion yet.

The hooks commit records at the end of each turn (and publish shared ones); never commit or push `records/`
yourself.

## 6. Consolidate, only when asked

When the user says "consolidate", "close it" or "we're done" (or picks close in a tidy):

1. `wh record pull` (shared records), then read every session file.
2. Write the **Conclusion**: the cause, its effect, the evidence, the fix (or the open question), how sure. Add
   **Follow-ups**: one line each, with an owner and a ticket when there is one.
3. Run `wh record lint <slug>` and fix what it reports.
4. `wh record status <slug> done --summary "<one sentence>"`.
5. If it is still private, ask once whether to share it.
6. Offer to remove worktrees it no longer needs (`wh wt rm`, to the trash).

"Park it" is `wh record status <slug> paused --note "<what it waits on>"`; "archive it" is `archived` with a
`--note`. Never close, park or archive on your own. The exception is a setting the user turned on: when the brief
says a record **closed automatically**, write its Conclusion from the sessions as above, show the user, and
remove `outcome: pending` from its front matter.

"Write the postmortem": read [references/postmortem.md](references/postmortem.md).
