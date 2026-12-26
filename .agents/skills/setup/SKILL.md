---
name: setup
description: Check and repair what wheelhouse needs on this machine and in this ops repo - Bun, git, the session hooks, config and policy files, kernel files, skills and their requirements, MCP servers, browse, the repos in repos.yaml, your own checks. Use when the user says "setup", "doctor", "nothing works", "the brief is missing", "hooks are not running", "new machine", "I added a skill", or a wh command fails. Not for first-time creation of an ops repo (init) or for extending it (wheelhouse).
---

# setup

1. **Run `wh doctor`** (`bun src/cli.ts doctor` until the shim is installed). It needs Bun and git, nothing
   else. If `bun` is missing, tell the user how to install it (macOS/Linux: the install script on bun.sh, or
   brew; Windows: the PowerShell install line on bun.sh, or scoop) and stop there: installing it is theirs to
   run.
2. **Read the report by section**, failures first. Every finding carries its own fix; say what you will do
   for each, then do it. Ask before anything that changes another repo, the system, or leaves the machine.
   - `wh doctor --fix` applies the safe fixes it marks (.gitignore lines, linking .claude/skills, syncing
     skills.yaml, mounting `records/` on the records branch); offer it when the report shows any. A fresh clone
     of a team's ops repo always needs it once.
   - `records` section: "not mounted" → `--fix`; "records live on the default branch" (an ops repo from 0.3)
     → offer `wh record migrate` (it moves them to their own branch with their history and makes one commit
     on the default branch; the user pushes that); a publish conflict → resolve it as the message says and show
     the user the result.
   - `wh doctor --online` also checks for a newer wheelhouse and newer skills, and asks `browse status` whether browse is paired.
3. **Hooks.** The brief at the start of a session is the proof they run; doctor's `hooks` section shows when
   each harness last ran them. Never ran: the agent was not started in this folder, or Bun is not on the
   PATH the harness sees. In Codex, check project trust and review `.codex/hooks.json` with
   `/hooks` or Settings → Hooks, then restart. Codex blocks calls requiring confirmation.
   OpenCode loads `.opencode/plugins/wheelhouse/`; Claude Code reads
   `.claude/settings.json`, whose hooks run `src/hook.sh`. Without Bun, a Claude Code session starts with a note to
   install it instead of the brief, and blocks every tool call but reads and the Bun install until the user
   installs it and restarts. Errors are in `.cache/hook.log`.
4. **Skills.** For a skill doctor flags:
   - front matter problems: fix `name` (same as the folder) and `description` in its `SKILL.md`;
   - duplicates (the same skill at user level and here): ask which copy to keep; the one in this repo is
     pinned and shared, the user-level one is theirs alone;
   - missing requirements (`bin:`, `mcp:`, `config:`, `env:`): follow the skill's own setup steps; for an
     MCP server, the harness's MCP configuration is the user's to change, so show them what to add;
   - registry entries not installed or changed: `wh skills sync`.
5. **browse** (optional): installed with its own installer, then `browse install` pairs the user's browser and
   configures their agents; its MCP server brings the browse skill. Both are the user's to run; explain them, and
   check with `wh doctor --online` afterwards.
6. **Your own checks**: `checks:` in `config.yaml` (read-only commands with a fix line). When the user adds a
   tool or connector that can break, offer to add one.
7. Run `wh doctor` again and report what changed and anything still open, with its reason.

Never read credential files or print secrets while checking; doctor checks without reading them.
