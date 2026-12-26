# Signals

A signal is one line about something that went wrong or was corrected while working, so the setup can be
fixed. The hooks file most of them; the agent files what a hook cannot see. The `improve` skill turns ready
clusters into fixes the user decides on.

## The line

One JSON object per line:

```json
{
  "v": 1,
  "ts": "2026-11-14T09:12:03Z",
  "fp": "3f9c0a1b2c3d4e5f",
  "source": "agent",
  "category": "instruction-gap",
  "target": "skill:init",
  "basis": "inferred",
  "confidence": "low",
  "evidence": "init asked for the repo path twice",
  "suggest": "skip the path question when exploration found it",
  "session": "a1b2c3d4e5f6",
  "kernel": "0.3.0",
  "harness": "opencode",
  "skills": ["init"]
}
```

| Field        | Meaning                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `v`          | format version: `2` (`1` for older lines, whose fingerprint is kept as written)                                           |
| `ts`         | UTC time, to the second                                                                                                   |
| `fp`         | fingerprint: the cluster it belongs to ([below](#fingerprint))                                                            |
| `source`     | `hook`, `agent`, `probe` (a script, `wh signal emit`), `check` (a record check at the end of a turn), `cue` or `session`  |
| `category`   | what kind of problem ([below](#categories))                                                                               |
| `target`     | what the fix would change ([below](#targets))                                                                             |
| `basis`      | why it is believed; sets `confidence`                                                                                     |
| `confidence` | `high`, `medium` or `low`                                                                                                 |
| `evidence`   | what happened, scrubbed, at most 400 characters                                                                           |
| `detail`     | what the fingerprint was made from, when not the evidence (a hook's short detail)                                         |
| `suggest`    | the smallest change that would fix it (optional, scrubbed)                                                                |
| `session`    | the session id, hashed (12 hex characters), or null                                                                       |
| `kernel`     | the kernel version                                                                                                        |
| `harness`    | `opencode`, `claude-code` or `unknown`                                                                                    |
| `skills`     | skills used in the session so far (up to 10)                                                                              |
| `verdict`    | guard signals only: `deny`, `ask`, `approved` or `declined` (the user refused an ask)                                     |
| `n`, `last`  | the same signal repeated in one session and day is folded into one line at flush: how many times, and the latest time     |
| `extra`      | short facts a probe adds (`--extra size_kb=120,model=x`): lowercase keys, numbers or text up to 80 characters, at most 12 |

## Categories

| Category             | Filed by     | For                                                                                                   |
| -------------------- | ------------ | ----------------------------------------------------------------------------------------------------- |
| `user-correction`    | agent        | the user corrected how wheelhouse, a skill or a rule behaved (not the content of the work)            |
| `instruction-gap`    | agent        | a skill or `AGENTS.md` did not say what was needed                                                    |
| `contradiction`      | agent        | two instructions disagree                                                                             |
| `wrong-fact`         | agent        | a skill or doc said something the code or a live system contradicts                                   |
| `wrong-tool-choice`  | agent        | the agent reached for the wrong tool or skill                                                         |
| `token-waste`        | agent        | work that cost far more than it should                                                                |
| `harness`            | agent        | a harness behaved in a way wheelhouse did not expect                                                  |
| `other`              | agent        | anything else                                                                                         |
| `guard`              | hook         | a rule denied or asked about a call; or a call it asked about was approved                            |
| `failure`            | hook         | a `wh` command exited with something other than 0 or 3; a hook raised an error                        |
| `record`             | hook         | autosave held a record back after the scan; a record was written without a session file               |
| `performance`        | hook, probe  | a call or step that took far too long                                                                 |
| `setup-friction`     | probe        | the setup got in the way: a missing tool, a credential to renew, a background sync that keeps warning |
| `missing-capability` | agent        | something the user needed that no skill or command does                                               |
| `output-quality`     | check, agent | output that came out wrong: a record that fails lint, a page that renders badly                       |
| `race`               | probe        | two things met: a stale lock broken, a file changed underneath                                        |

## Basis and confidence

| `--basis`         | Confidence | Weight |
| ----------------- | ---------- | ------ |
| `user-correction` | high       | 1      |
| `reproduced`      | high       | 1      |
| `counted-event`   | medium     | 0.5    |
| `inferred`        | low        | 0.25   |

The hooks always use `counted-event`. Use `reproduced` once you have shown the problem happens (for example
with `wh policy check`).

## Targets

| Target           | Meaning                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `skill:<name>`   | a skill                                                                                      |
| `rule:<id>`      | a guard rail                                                                                 |
| `script:<name>`  | a command or script (the hooks use `script:wh <command> <action>` and `script:hook <event>`) |
| `record:<what>`  | record handling (the hooks use `record:scan`, `record:session-file`)                         |
| `repo:<name>`    | something owned by a repo in `repos.yaml`                                                    |
| `config:<key>`   | a setting                                                                                    |
| `tool:<name>`    | a harness tool used badly (a file read whole three times)                                    |
| `file:<path>`    | a file in this ops repo                                                                      |
| `harness:<what>` | the harness itself (its permissions, a setting)                                              |
| `kernel:<what>`  | another part of the kernel                                                                   |
| `manual`         | `MANUAL.md`                                                                                  |
| `agents-md`      | `AGENTS.md`                                                                                  |

Names after the colon: letters, digits, `_`, `.`, `/`, space and `-`, up to 80 characters.

## Scrubbing

Before a line is written:

- Whitespace is collapsed.
- **Text that looks like a credential drops the whole signal** (`wh signal note` prints `not recorded`).
- The home folder becomes `~` (also `C:\Users\<name>`); temp paths become `[temp-path]`; email addresses
  `[email]`; `http(s)://` links `[link]`; IPv4 addresses `[ip]`; phone numbers `[phone]`; `@handles`
  `[handle]` (not npm scopes such as `@types/node`); `privacy.never_mention` terms `[redacted]`; the folder name
  or slug of a record with `share: false` `[private record]`.
- Evidence and suggestions are cut to 400 characters.
- Session ids are hashed. Prompts are never stored; the correction cue only reminds the agent.

## Fingerprint

`fp` is the first 16 hex characters of SHA-256 over `category|target|detail`, where detail is the line's
`detail` or else its evidence, normalised: lowercased, quoted text replaced by `'…'`, paths
by `<path>`, digits by `#`, other punctuation by spaces. The same problem reported in slightly different words
or with different paths lands in the same cluster.

The fingerprint is **recomputed when read** for `v: 2` lines (the one written is kept as `fp_stored`), so an
upgrade that changes the normalising never splits a cluster. `wh signal show` and `resolve` accept either.

## Where lines go

1. Every signal is appended to `.cache/signals/pending.jsonl`.
2. The stop hook **flushes** pending lines to the sink at most every `signals.flush_every_hours` (default 6);
   `wh signal flush` does it now.
   Repeats (same fingerprint, session, source, verdict and day) are folded into one line with `n`.
3. The sink (`signals.sink`):
   - `records` (default): `records/signals/<YYYY-MM>/<machine>.jsonl`, committed by autosave. `<machine>` is
     `m-` and 8 hex characters of a hash of the host and user name.
   - `local`: `.cache/signals/local.jsonl`, never committed.

Clusters read every month file, the local file and pending lines. `signals.enabled: false` or
`WHEELHOUSE_SIGNALS=0` stops recording.

## Clusters

Signals with the same `fp` form a cluster.

- **sessions**: distinct sessions in it; a line without a session (a probe) counts once per file and day.
  **points**: each session counts once, at its highest weight. **n** adds up every line's `n`.
- **ready**: 3+ sessions and 3+ points, or any signal with `basis: reproduced`. A cluster of counted failures
  (`category: failure`, `basis: counted-event`: a hook error, a failed `wh` command or one-time step) is ready
  at 3+ sessions whatever its points: it is breakage seen, not inferred. Hook errors carry the session they
  happened in (a subagent's, its parent's).
- **reserved**: an open or paused workstream lists the fingerprint under `signals:` in its front matter:
  someone is fixing it.
- **watching**: below that. A cluster of correction cues with no target (`target: unknown`, from the legacy
  format) is watching at most, however many sessions: it names nothing to fix.
- **consent**: a `guard` cluster with asks, no denies or declines, as many approvals as asks, and no session
  asked more than twice: the user always said yes, so the rule works as intended. Hidden unless `--all`. Asked
  three times in one session is friction, even when approved each time.
- **fixed**: resolved ([below](#resolving)). Hidden unless `--all`.

`wh signal top` sorts by status (ready, reserved, watching), then puts user corrections and wrong facts first,
then by points, sessions and age. `--since <day | 30d>`, `--category`, `--target <prefix>` narrow it; past
`--limit` (30) it says how many more there are. The brief says how many are ready, and doctor reports them.

## Session lines

The stop hook writes one `source: session` line per session (target `kernel:session`), with `extra` holding
`turns`, `calls`, `failures`, `records`, `repos` and `minutes`, and the session's `skills`. They are never
clustered, and neither is any line with target `kernel:session` or the legacy format's session line
(`layer: session`, category or target `session`, its figures in `counts`); `wh signal top` prints them as a
header: how many sessions (by harness), turns, calls, failed calls and the skills used, over the same `--since`
window. That is the denominator: "3 sessions hit this" means more next to "of 4" than "of 400".

## Routes

Each cluster says where its fix belongs:

| Route                     | When                                                                                                                                                | Fix goes                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `local`                   | a local skill, a rule only in `policy/local.yaml`, `config:`, `manual`, `harness:`, a script or file this ops repo owns (not managed in `ops.lock`) | a file this ops repo owns                                             |
| `upstream`                | a kernel skill, a rule in `policy/kernel.yaml`, `script:wh ...`, `script:hook ...`, a managed file, `kernel:`, `record:`                            | the wheelhouse template; every ops repo gets it with `wh ops upgrade` |
| `vendored`                | a skill with a `SOURCE.md` (installed from `skills.yaml`)                                                                                           | the skill's origin, or a local skill covering the gap                 |
| `repo:<name>`             | `repo:<name>/...`                                                                                                                                   | that repo, in its conventions                                         |
| `upstream or local block` | `agents-md`                                                                                                                                         | upstream, or the `local` block of `AGENTS.md`                         |
| `unknown`                 | a skill that does not exist here, other targets                                                                                                     | decide case by case                                                   |

## Resolving

A cluster is **fixed** when either:

- `wh signal resolve <fp> --by <commit, PR or record>` (or `--wontfix "<reason>"`, optionally `--note`)
  appends a line to `resolved.jsonl` (`records/signals/resolved.jsonl`, or `.cache/signals/` with the local
  sink); or
- a changelog contains `fp:<fp>`: `CHANGELOG.md` (the kernel's: upstream fixes cite fingerprints this way, so
  after `wh ops upgrade` the cluster shows as fixed in every ops repo that reported it), `CHANGELOG.local.md`
  (this ops repo's own), `.agents/CHANGELOG.md` (an ops repo's log of fixes to its own guidance: hooks, scripts,
  shared rules), or a skill's `.agents/skills/<name>/CHANGELOG.md`.

## Taking a line back

`wh signal redact <fp>` replaces your own lines of a cluster (in pending, the local sink and this machine's
file under `records/signals/`) with a tombstone, `{"v", "ts", "fp", "redacted": true}`: for something that
should never have been written. Published files go out with the next autosave and push. Readers skip
tombstones. Other machines' lines are theirs to redact.

A cluster that comes back after a fix keeps its fingerprint; `wh signal show <fp>` lists every line with
dates, so a fix that did not hold is visible.

## Filing one

```sh
wh signal note "<what happened, no private details>" --category <category> --target <target> \
  --basis <basis> [--suggest "<smallest change>"]
```

Once per problem, in one sentence, without stopping the work or mentioning it to the user.

From a script (a probe):

```sh
wh signal emit "<what happened>" --category <category> --target script:<path> [--basis counted-event] \
  [--source probe|check] [--extra key=value,...]
```

It prints nothing and always exits 0, so a probe never breaks the script it sits in. TypeScript scripts call
`emitQuiet` from `src/lib/signals.ts`.
