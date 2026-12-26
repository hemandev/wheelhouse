# 9. A skills registry instead of vendoring skills into the kernel

Date: 2026-11-14 · Status: accepted · Supersedes [0007](0007-vendored-skills.md)

Third-party skills are no longer copied into the template as kernel files. Each ops repo lists them in
`skills.yaml` (seeded, so yours) and `wh skills sync` installs them into `.agents/skills/<name>/`, recording
exactly what was installed in `skills.lock`.

- **git** entries name a repo, a folder and a ref; the commit is pinned in `skills.lock` and only moves with
  `wh skills update`. The license file is copied along, and a `SOURCE.md` says where the skill came from.
- **command** entries run a command that prints a `SKILL.md`. The first is `browse skill`: the `browse` CLI
  ships its own skill, which should match the installed version of the tool rather than a copy in our repo.
  It is optional and skipped when `browse` is not installed.

## Why

- A pinned skill was a kernel file only so that it could be updated. That tied third-party release cycles to
  wheelhouse releases and made every ops repo carry every vendored skill.
- Owning the list lets each ops repo add, drop or pin skills without a kernel change, and without drift.
- The lock keeps installs reproducible, and a hash of the installed folder tells a local edit from an
  upstream change, so sync never overwrites an edit without `--force`.

## Consequences

- Kernel skills stay kernel files (`init`, `setup`, `wheelhouse`, `investigate`, `workstream`, `improve`,
  `upgrade`). Skills the kernel's instructions lean on (`grilling`, `research`, `code-review`,
  `diagnosing-bugs`) are default entries in the seed.
- Signals about a registry skill route to `vendored`: the fix goes to its origin, or into a local skill.
- A skill can declare `provides`, `requires` and a `check` under `metadata.wheelhouse`, so doctor can tell
  whether any skill, wherever it lives, has what it needs.
