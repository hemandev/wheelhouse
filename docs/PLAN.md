# Roadmap

wheelhouse: one place every agent conversation about your repos and systems starts from, for a person (home
server, dotfiles, notes) or a team (services, on-call, releases). Durable records, guard rails, routing to the
right repo, and a loop that makes the setup better over time.

## Principles

- **Small kernel, everything else is yours.** The template versions only the kernel. Repos, the manual,
  connectors, local guard rails and your skills are created with `init` and owned by the ops repo; upgrades
  never overwrite them.
- **The repo decides craft, the ops repo decides safety.** Inside a repo its own `AGENTS.md` and skills win
  over the ops repo's, which win over user-level skills. What needs confirming and what never happens is
  decided by the ops repo.
- **Reads free, writes confirmed, some things never.**
- **Nothing destructive happens in the background.** Background work reports; the user decides. What it
  tidies on its own (finished worktrees, opt-in record closing) can always be undone.
- **Hooks never stop the work.**
- **Don't overcomplicate.** A feature goes in when a pilot needs it.

## Shipped

### 0.1.0: the kernel skeleton

- `wh` command line in standard-library Python: `doctor`, `brief`, `record`, `repos`, `ops`, `policy`, `scan`,
  `hook`.
- `kernel.yaml` (managed, blocked, seeded), `wh ops new`, `ops.lock`, `wh ops drift`.
- Records (investigations and workstreams, one file per session with a Hand-off), autosave after a scan.
- Guard rails as data, locked rules, unattended mode; `path:` repos with `protect:`.
- OpenCode adapter; skills `init`, `setup`, `investigate`, `workstream`; four vendored third-party skills.

### 0.2.0: signals and upgrades (the last Python kernel)

- Improvement signals from hooks and agent notes, scrubbed, clustered, routed; the `improve` skill.
- `wh ops upgrade` with a 3-way merge, and the `upgrade` skill. `CHANGELOG.md` became a kernel file.

### 0.3.0: Bun and TypeScript

- The kernel ported to Bun and TypeScript with no npm dependencies; the OpenCode plugin runs it in-process;
  Claude Code hooks.
- Doctor v2: machine, ops repo, hooks heartbeat, skills everywhere, MCP, browse, context, repos, records,
  signals, your own checks; `--fix`, `--online`, `--json`.
- `skills.yaml` and `skills.lock` replace vendored skills; `metadata.wheelhouse` in skills.
- `MANUAL.md`, the operating manual, with "In short" in every brief.
- `wh status`, `wh dashboard --json`, `wh ui` (OpenTUI), `wh setup shim`, `wh record tidy`, `wh sync`.
- Prompt routing to a likely repo, uncommitted-file notes, hand-off nudges, daily background refresh.
- An interactive `init`, the `wheelhouse` skill, and these docs.

Next: a home-server pilot, used for real for two weeks. Done when routing picks the right repo, an
investigation and a workstream each span several sessions with usable Hand-offs, and no uncommitted file in a
`path:` repo is lost.

## 0.4: repos by url

For repos that live on a git host rather than as a folder you already work in.

- **Mirrors.** A bare mirror per `url:` repo in the per-user state folder, fetched in the background.
- **Standing worktrees** kept fresh at the default branch, for reading and answering questions about the code.
- **Pinned worktrees** for a branch, tag, commit or pull request. One worktree can serve several records; it
  becomes a removal candidate only when every record attached to it is done.
- **Removal only through tidy**, never in the background. Removing saves a patch of tracked changes and an
  archive of ignored files (minus build folders) to the state folder for 30 days, and is blocked by unpushed or
  detached commits.
- **History without a worktree**: log between two commits, diff, code owners, search, straight from the mirror.
- The `repos.yaml` keys refused today (`default_branch`, `install`, `codegen`, `standing`, `local_files`,
  `size_hint`) arrive with it.

## Team mode

Today team mode gives the team manual and checks records for outside email addresses; everything else works
as solo. Coming:

- **Records on their own branch**: an orphan branch mounted at `records/`, private until shared; shared records
  pushed after each turn by whoever works on them.
- **A static site** of shared records, publishable on any host.
- **The team interview** in `init`, filling the team manual, and team skills generated from it using worked
  examples.
- **Connectors by capability** shipped as worked examples for a first team pilot on a non-GitHub stack.

## Later

- **More harnesses.** Any harness with hooks shares `wh hook`; only the adapter differs.
- **Compiled binaries** (`bun build --compile`) for people who do not want Bun installed.
- Signals: tombstones for a published line, session summaries, an optional upstream sink.

## Out of scope until needed

A chat front end, shipped connectors beyond what a pilot needs, more third-party skills by default.
