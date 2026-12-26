# Security

## Reporting a vulnerability

Please report security problems privately, through GitHub's private vulnerability reporting: on the
repository page, open **Security**, then **Report a vulnerability**. Do not open a public issue. Include the
wheelhouse version (`wh version`), your OS and harness, and the smallest steps that show the problem. You will
get an answer as soon as a maintainer can look at it; please allow time for a fix before telling others.

## What wheelhouse protects, and what it does not

wheelhouse helps a coding agent that **means well** avoid costly mistakes: force-pushing, discarding someone's
uncommitted work, reading a credential file, committing a secret into a record. **The guard rails are a safety
net, not a sandbox.** They match tool calls against patterns. An agent (or a prompt injected into what it
reads) that sets out to get around them can: a command can be spelled in ways no pattern catches, a script can
do what a command would, and a tool the rules do not know about is only checked by name. If you need
isolation, run the agent in a container, a VM, or under an account with limited permissions.

## What is enforced where

| Protection                                   | Where it applies                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Guard rails (allow, ask, deny per tool call) | Only in harnesses whose hooks call wheelhouse: OpenCode (the plugin), Codex (trusted project hooks, ask blocks) and Claude Code (`.claude/settings.json`), and only for sessions started in the ops repo. Other harnesses get the same rules as text in `AGENTS.md`, unenforced                                                                                                                                     |
| Locked rules                                 | Cannot be disabled from `policy/local.yaml`. They can still be changed by editing `policy/kernel.yaml`, which the guard asks about first and `wh ops drift` shows                                                                                                                                                                                                        |
| Unattended runs                              | `WHEELHOUSE_UNATTENDED=1` turns every ask into a deny                                                                                                                                                                                                                                                                                                                    |
| Credential files                             | Reading `~/.ssh` keys, `.aws/credentials`, `.netrc`, `.git-credentials`, `gh/hosts.yml`, `.docker/config.json`, `.kube/config` and `.pem`/`.key`/`.p12`/`.pfx` files is refused; writing most of them is refused; naming them in a shell command asks                                                                                                                    |
| Secret scan on autosave                      | Records with a credential-shaped string, a never-mention term, an outside email address (team mode or `privacy.internal_domains`) or a file over 5 MB are not committed. Pattern-based: it catches common token formats, not every secret                                                                                                                                |
| Config files                                 | `ops.yaml`, `config.yaml`, `config.local.yaml` and `repos.yaml` refuse token-shaped values                                                                                                                                                                                                                                                                               |
| Signals                                      | A signal holding a credential-shaped string is dropped; emails, links, IPs, home and temp paths are replaced. Prompts are never stored                                                                                                                                                                                                                                   |
| Pushes and outside writes                    | Ask in the harness each time (`git push`, MCP tools with a writing verb). Autosave and background sync never push. The one standing push: records the user marked shared are published to the ops repo's own remote after each turn (`records.autopush: false` turns it off); private records never leave the machine, and a plain `git push` from `records/` is refused |

wheelhouse never reads your credentials itself: doctor checks that a tool is installed or logged in by running
the tool's own read-only command, and `mcp:` requirements read only server names from harness config.

## In scope

- A way for a tool call to get past a **locked** rule in a supported harness without editing kernel files.
- Autosave committing a record that the scan should have held back, for the token formats it lists.
- A secret or private detail reaching a signal line, `.cache/` files meant to be shared, or command output.
- Background work (`wh sync`, autosave, the hooks) deleting, pushing or overwriting anything.
- `wh ops upgrade` or `wh skills sync` writing outside the ops repo, or running code from the template or a
  skill source without the user asking.

## Out of scope

- Bypassing patterns with deliberately obfuscated commands, or through tools and harnesses wheelhouse does not
  hook: the guard rails are not a sandbox.
- What a skill, MCP server or CLI you installed does once you allow it.
- Secrets in formats the scan does not know, and secrets you put in files outside `records/`.
- Problems in Bun, git, the harnesses, or third-party skills (report those to their projects; for skills
  installed from `skills.yaml`, the `SOURCE.md` in each names its origin).
