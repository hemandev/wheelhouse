# 8. Bun and TypeScript

Date: 2026-11-14 · Status: accepted · Supersedes [0002](0002-standard-library-python.md)

The kernel moves from standard-library Python to TypeScript on Bun, in 0.3.0. The file formats stay the same:
`ops.yaml`, `ops.lock`, `repos.yaml`, records, signal lines, `policy/*.yaml`.

## Why

- **One runtime for the core and the UI.** The terminal UI is built on OpenTUI, which runs on Bun. With the
  kernel on Bun too, `wh ui` and `wh dashboard --json` share the same code and the same data.
- **In-process OpenCode hooks.** OpenCode runs its plugins on Bun, so the plugin imports `src/lib/hook.ts`
  directly: no subprocess per tool call, and the guard rails answer in milliseconds.
- **TypeScript for contributors.** Types document the payloads and file shapes, and catch mistakes before a
  hook fails in someone's session.
- **No npm dependencies in the core.** Bun has YAML, globbing, process spawning, hashing, JSONC and semver
  built in, so `src/` imports only `node:` modules and Bun's APIs. An ops repo needs Bun and git, nothing to
  install. Dev tooling (types, oxlint) stays in the template.
- **Room for compiled binaries later.** `bun build --compile` can produce a single `wh` executable per
  platform, for people who do not want Bun installed.

## Costs

- **Bun is not preinstalled** anywhere, unlike Python on most Unix machines. The README, the `setup` skill and
  doctor give the official one-line installs; installing is the user's step.
- **Windows support in Bun is younger** than on macOS and Linux. CI runs the full test suite on Windows, and
  the code follows the cross-platform rules in CONTRIBUTING.md (path APIs, argument lists, CRLF-safe hashing).
- **Bun's YAML parser silently keeps the last of duplicate keys and reports some errors without line numbers.**
  `src/lib/yaml.ts` adds its own duplicate-key check with the line, and refuses multi-document files, so a
  config mistake is reported where it is.
- Minimum Bun 1.3.14, which OpenTUI needs.
