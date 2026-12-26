# Sandbox mode

An ops repo can run in a throwaway container, one per conversation, such as a chat bot that starts an agent per
thread. Nobody sits at that keyboard, the container is deleted when it goes idle, and its host may publish only
some of what a laptop would. The image sets **`WHEELHOUSE_SANDBOX=1`**, and wheelhouse behaves like this:

| Area      | In a sandbox                                                                                                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Records   | New records start shared, whatever `records.share_new` or `--private` say: a private record would be deleted with the container                                                                                   |
| Publishing | After every turn that saved something, with no ten-minute pause between pushes. Set `records.push_timeout` (seconds) when the host holds a push for someone's approval                                           |
| Signals   | Kept in `.cache/signals/`, never committed to the records branch (as `signals.sink: local`)                                                                                                                       |
| Start     | No per-machine work: no `wh sync`, no `wh ops pull`, no one-time `migrations:` steps, no git hook setup. Teammates' records are still pulled                                                                       |
| Guard     | Unattended: an ask is a deny ("Nobody can confirm it in this sandbox …"), except the rules `policy/local.yaml` lists under `sandbox_pass:`, which the host confirms itself. Rules with `when: sandbox` apply only here |

Two more variables are read whenever they are set, in a sandbox or not:

| Variable                 | Effect                                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WHEELHOUSE_AUTHOR`      | The handle records are written under (session file names, `author:`), instead of `me.handle` or `git user.name`. Use the person the conversation is with                                                         |
| `WHEELHOUSE_RECORD_META` | A JSON object of extra front matter for new records, e.g. `{"chat_thread": "https://chat.example/archives/C1/p1"}`. Keys are lowercase words (`a-z`, digits, `_`); values are one-line strings up to 500 characters. Keys a record sets itself (`title`, `status`, `share`, `author`, …) are ignored |

The agent cannot set any of these, nor `WHEELHOUSE_CLONE_URL` (below), in a command: the locked kernel rule
`sandbox-by-hand` refuses it.

## Fast clones

A sandbox keeps no mirrors (a large repo's mirror would not fit, nor be worth its time). Instead every
`wt/<repo>/<slug>` is a clone of its own, made for reading code:

- **depth 1, blobless, single branch, no tags, detached.** File contents come from the remote when something
  reads them.
- **Where from:** `WHEELHOUSE_CLONE_URL` (set by the image) is a template with `{host}` and `{path}` (owner/name), for a
  host that proxies clones, e.g. `https://relay.internal/s/github/{path}.git`. Without it, the repo's own url.

| Command                                                                 | In a sandbox                                                                                                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wh repos sync <name> [--path DIR] [<history>]`                         | the standing clone, `wt/<repo>/<default branch>`: made, or moved to the latest while clean; `--path` adds sparse folders to it                           |
| `wh wt new <repo>/<slug> [--ref R \| --pr N] [--path DIR]... [<history>]` | a clone at a branch, a full SHA or a pull request; `--path` makes it sparse (top-level files always come). A short SHA and `--branch` are refused      |
| `wh wt switch <repo>/<slug> --ref R`                                    | the same clone at another ref, keeping its history window; never the standing one or one with changes                                                    |
| `wh wt deepen <repo>/<slug> <history>`                                  | more of HEAD's history; never shortens                                                                                                                   |
| `wh repos log\|diff\|show\|owners\|search`                              | read a clone that holds what they name (log: the history between). Nothing fetches a commit to answer; the error names the `deepen`, `switch` or `new` to run |
| `wh wt rm`                                                              | deletes the clone (no trash: the sandbox is thrown away anyway)                                                                                          |
| `wt push`, `wt run`, `--branch`, `repos adopt`, mirrors                 | refused                                                                                                                                                  |

`<history>` is `--since <Nd|Nw|Nm|Ny|YYYY-MM-DD>` (at most 2 years back), `--commits N` (at most 5000) or
`--all-history`. That lifts both caps, and alone it is the whole history; it is refused for a repo whose `size_hint`
is 500 MB or more. Clones are capped at `worktrees.max` (10 when unset); standing ones don't count. `search` greps
a clone's checkout, so it needs one at that ref.

The kernel's `repos-sync-named` rule asks before `wh repos sync <name>` of a repo not cloned yet (here: no standing clone), because locally it may clone a large mirror.
In a sandbox that ask would be a deny. An ops repo whose sandbox should make standing clones lists it under
`sandbox_pass:`.

## The image

- Copy the ops repo's files; it needs no `.git` of its own.
- Clone the records branch to `records/` (`git clone --branch <records.branch> --single-branch <url> records`).
  A standalone clone counts as mounted, and publishing uses its `origin`.
- Install Bun and run `bun install --frozen-lockfile` (the hooks and `wh` run on Bun).
- Set `WHEELHOUSE_SANDBOX=1`, `WHEELHOUSE_CLONE_URL` when clones go through a proxy, and `WHEELHOUSE_AUTHOR` /
  `WHEELHOUSE_RECORD_META` per conversation.

## Testing the rules

A case in `policy/tests.yaml` with `mode: sandbox` is decided as in a sandbox, so the ops repo can check what
passes and what is refused there ([policy.md](policy.md#testing-your-rules)):

```yaml
cases:
  - command: gh pr comment 12 --body "done"
    mode: sandbox
    expect: allow # gh-write is in sandbox_pass
  - command: rm -rf build
    mode: sandbox
    expect: deny # an ask, and nobody can confirm it
```
