# 12. url: repos are mirrored, and work happens in worktrees

Date: 2026-11-14 · Status: accepted

A `url:` entry in `repos.yaml` is a repo wheelhouse clones and manages, unlike a `path:` repo it only works in.

- **One bare mirror per repo, in the per-user state folder** (shared by every ops repo on the machine),
  fetched by `wh sync` and before each new worktree.
- **Worktrees in the ops repo**, at `wt/<repo>/<slug>`: gitignored, visible to search through `.ignore`.
  A **standing** worktree, detached at the default branch and fast-forwarded by `wh sync` while clean, answers
  "how does X work" questions. Others are made for a record: at a ref, a pull request (`--pr N`, refs per
  code host), or on a new branch, and attached to one or more records.
- **Nothing is lost on removal.** `wh wt rm` refuses a worktree with unpushed commits unless forced, and always
  first saves a patch of uncommitted changes, untracked and ignored files (no dependency folders) and any
  unpushed commits (a git bundle) to a trash folder kept 30 days; `wh wt restore` brings it back.
- **History without a worktree**: `wh repos log|diff|show|owners|search` read the mirror directly.
- **Pushing** goes through `wh wt push` (rebase, retry, never force) and only for branches made here.

## Why

- Service repos fit worktrees better than folders worked on in place: several records can each have their
  own checkout at the right commit without touching the person's own clone.
- A shared mirror saves disk and fetch time across ops repos; worktrees inside the ops repo keep agents' file
  tools and search working with ordinary relative paths.
- The trash makes cleanup safe enough to suggest freely (tidy offers it when a record closes).

## Consequences

- `path:` repos are unchanged ([0005](0005-path-repos-in-place.md)); an entry is one or the other.
- The `install` and `codegen` commands in `repos.yaml` run in the background in a new worktree, logged in
  `.cache/wt/`.
- Identity per repo (`identity: "Name <email>"`) is set on the mirror, so every worktree commits with it.
