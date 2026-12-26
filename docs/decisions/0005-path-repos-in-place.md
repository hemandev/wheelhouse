# 5. `path:` repos are worked on in place and never cleaned up

Date: 2026-11-14 · Status: accepted

Folders like dotfiles or a home server hold uncommitted state that is not the agent's. The agent works in the
real folder, never discards changes it did not make, stages only its own files, and asks before touching
`protect:` paths. Worktrees are only for `url:` repos.
