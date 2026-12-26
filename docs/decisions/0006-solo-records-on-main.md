# 6. Solo records live on the main branch

Date: 2026-11-14 · Status: superseded by [0011](0011-records-branch-and-sharing.md)

Simplest for one person: `records/` in the ops repo, committed by autosave, never pushed by it. Team mode moves
records to an orphan branch mounted at `records/`; autosave commits in whichever repo holds `records/`.
