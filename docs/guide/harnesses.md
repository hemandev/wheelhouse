# Harnesses

wheelhouse works with any agent that reads `AGENTS.md` and Agent Skills. The session hooks (brief, routing,
guard rails, autosave, signals) need a harness with hooks and an adapter. Three ship today.

|                              | Codex | OpenCode          | Claude Code                                                    | Others                                    |
| ---------------------------- | --- | ----------------- | -------------------------------------------------------------- | ----------------------------------------- |
| Instructions (`AGENTS.md`)   | yes | yes               | through `CLAUDE.md`, which imports it                          | if the harness reads it                   |
| Skills                       | `.agents/skills/` | `.agents/skills/` | `.claude/skills` (a link to `.agents/skills/`; not on Windows) | if the harness reads one of these folders |
| Brief at session start       | yes | yes               | yes                                                            | run `wh brief` yourself                   |
| Likely repo, related records | yes | yes               | yes                                                            | no                                        |
| Guard rails enforced         | ask blocks | yes               | yes                                                            | **no**                                    |
| Autosave of records          | yes | yes               | yes                                                            | no: commit `records/` yourself            |
| Signals from hooks           | yes | yes               | yes                                                            | no; `wh signal note` still works          |

## OpenCode

Nothing to configure. OpenCode loads plugins from `.opencode/plugins/` in the folder you start it in, and the
wheelhouse plugin (`.opencode/plugins/wheelhouse/index.ts`) runs the kernel in-process. Start OpenCode **in
the ops repo**:

```sh
cd ~/ops
opencode
```

Each hook has a time limit; one that fails or runs late is skipped and logged to `.cache/hook.log`. MCP servers
configured in `opencode.json` (in the ops repo, `.opencode/`, or your global OpenCode config) are seen by
doctor and by `mcp:` requirements.

## Codex

Install Bun and Git, then open the ops repo in a current Codex client with project hooks.
Review the project and the five commands in `.codex/hooks.json`. Trust the project and approve the
hooks in `/hooks` (CLI) or Settings → Hooks (desktop). Restart the session and check for the
Wheelhouse brief and the Codex heartbeat in `wh doctor`. Review changes again after upgrades.
Codex skips untrusted hooks.

Codex blocks calls that require Wheelhouse confirmation. Use a harness with interactive approval
for those actions. See [Codex hook coverage](../reference/hooks.md#codex).

## Claude Code

`.claude/settings.json` (a kernel file) registers the hooks: each event runs
`sh "$CLAUDE_PROJECT_DIR/src/hook.sh" <event> --harness claude-code`, which finds Bun and runs
`bun src/cli.ts hook <event>`. Start Claude Code in the ops repo:

```sh
cd ~/ops
claude
```

- Claude Code reads `CLAUDE.md`, not `AGENTS.md`. The kernel ships a `CLAUDE.md` holding only `@AGENTS.md`
  (Claude Code's import), so both harnesses read the same instructions.
- Bun must be installed: on the `PATH` Claude Code sees, or in `~/.bun/bin` (or `$BUN_INSTALL/bin`). Without it
  the session starts with a note asking you to install Bun, and every tool call but reads and the Bun install
  is blocked until you do and restart Claude Code.
- Skills: on macOS and Linux, `wh ops new` links `.claude/skills` to `.agents/skills` (`wh doctor --fix`
  recreates a missing link). On Windows no link is made, because git would commit a junction's contents as a
  second copy; copy the skills you need into `.claude/skills` yourself (doctor reminds you).
- MCP servers in the ops repo's `.mcp.json` are seen by doctor and `mcp:` requirements.
- If you keep your own settings in `.claude/settings.local.json`, Claude Code merges them with the kernel's
  hooks.

## Other harnesses

Any harness that reads `AGENTS.md` follows the rules written there, and one that reads `.agents/skills/` gets
the skills. Without hooks:

- Run `wh brief` at the start of a session and paste it, or ask the agent to run it.
- **No guard rails are enforced.** `AGENTS.md` describes them, and the agent can check a command with
  `wh policy check --command "..."`, but nothing stops a call.
- Records are not autosaved: commit `records/` yourself after `wh scan records`.

To write an adapter for another harness, call `wh hook <event>` with the payload on stdin and map the result
to the harness's own format. The protocol is in [reference/hooks.md](../reference/hooks.md); the Claude Code
translation in `src/lib/hook.ts` is a short example.

## Checking the hooks run

The brief at the start of a session is the proof. `wh doctor`'s hooks section shows when each harness last ran
them. "The session hooks have not run here yet" means the agent was not started in this folder, or Bun is not on
the `PATH` the harness sees.
