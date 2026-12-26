---
name: upgrade
description: Bring this ops repo's wheelhouse kernel up to a newer template version - see what changed, apply it, merge local edits, resolve conflicts, check, commit. Use for "upgrade wheelhouse", "update the kernel", "pull upstream changes", "get the latest wheelhouse". Not for changing the template itself.
---

# upgrade

Your own files (`repos.yaml`, `config.yaml`, `policy/local.yaml`, records, your skills, the `local` block of
`AGENTS.md`) are never touched. Kernel files you have not edited are replaced; ones you edited are merged.

1. **Clean start.** `git status`: anything uncommitted outside `records/` must be committed or set aside first
   (the upgrade refuses otherwise), so the upgrade is one reviewable diff.
2. **Preview.** `wh ops upgrade --dry-run` targets the latest release (`--ref <tag or branch>` for another
   version, `--ref HEAD` for unreleased commits). Explain the
   list: `update` (replaced), `merge` (your edit and upstream combined), `conflict` (needs a decision), `add`,
   `remove`, `keep` (your edit stays, upstream unchanged), `seed` (a new file that is yours from now on).
3. **Apply.** `wh ops upgrade` with the same arguments.

   A kernel whose own `wh` cannot upgrade it (too old, or broken) can be upgraded by a newer template's: clone
   the template anywhere, then `WHEELHOUSE_ROOT=<this repo> bun <template>/src/cli.ts ops upgrade`
   (PowerShell: `$env:WHEELHOUSE_ROOT="<this repo>"; bun <template>\src\cli.ts ops upgrade`).

4. **Skills.** The upgrade lists new default skills your `skills.yaml` lacks, with the entries to paste; it never
   edits `skills.yaml`. Offer to add them (the user decides), then `wh skills sync` installs them. `wh skills outdated`
   shows newer versions of the ones you have; `wh skills update <name>` takes one.
5. **What's new.** The upgrade prints the changelog sections between the two versions; summarise them for the
   user in a few lines, especially anything that changes how they work.
6. **Conflicts.** For each: the file has `<<<<<<< yours` / `>>>>>>> upstream` markers, or a `<name>.upstream`
   copy sits next to it. Explain both sides and propose a resolution; the user decides. Remove the markers or
   the `.upstream` copy once resolved.
7. **Check.** `wh doctor`. The next `wh ui` offers to reinstall its dependencies if `ui/bun.lock` changed.
8. **Commit** when the user agrees: `git add -A` (this is the ops repo, not a `path:` repo) and
   `git commit -m "Upgrade wheelhouse to <version>"`. Pushing is a separate, confirmed step.
9. **Records off main** (upgrading from 0.3 or before): doctor reports "records live on the default branch".
   Offer `wh record migrate` once, after the upgrade is committed: it moves `records/` to its own branch with
   its history and commits that on the default branch. Sharing records and the site need it; the user decides.
10. Tell the user to restart the agent so the new hooks and skills load.
