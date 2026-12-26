## What

<!-- What this changes, in a few lines. -->

## Why

<!-- The problem it solves. Link the issue, and cite signal fingerprints as fp:<id> if it fixes a cluster. -->

## Checklist

- [ ] A line in `CHANGELOG.md` under Unreleased (what changed and why)
- [ ] `bun run verify` passes (types, formatting, lint, tests)
- [ ] Windows considered: paths through `node:path`, argument lists rather than shell strings, CRLF-safe (CI runs macOS only)
- [ ] Docs updated where a command, flag, config key or file changed (`docs/reference/`, README)
- [ ] `kernel.yaml` updated if a file should (or should no longer) ship into ops repos
