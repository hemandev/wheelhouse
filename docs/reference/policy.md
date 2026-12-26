# Guard rails

Wheelhouse checks calls exposed to its pre-tool hook. Codex blocks both ask and deny decisions. The
answer is **allow**, **ask** (the harness asks the user, showing the rule's reason) or **deny** (refused, and
the agent sees the reason). Rules are data in three files, read in this order:

| File                   | Whose                              | Notes                                                                                                    |
| ---------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `policy/kernel.yaml`   | the kernel                         | Change it upstream. A local edit asks first and is merged on upgrade                                     |
| `policy/local.yaml`    | the ops repo's (committed)         | Add rules; disable earlier rules that are not locked                                                     |
| `policy/personal.yaml` | yours alone (gitignored, optional) | The same, for this machine only: a rule about a repo of your own, or a team rule you loosen for yourself |

`policy/tests.yaml` (yours) holds cases the rules should decide a given way; `wh policy test` runs them
([below](#testing-your-rules)).

## How a decision is made

1. The tool call is sorted into a **kind** by its name (case-insensitive):

   | Kind     | Tool names                                                                                                                                                      |
   | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | shell    | `bash`, `shell`, `run_shell_command`, `terminal`, `powershell`                                                                                                  |
   | write    | `write`, `edit`, `multiedit`, `patch`, `apply_patch`, `str_replace_editor`, `notebookedit`                                                                      |
   | read     | `read`, `grep`, `glob`, `list`, `ls`, `view`                                                                                                                    |
   | builtin  | `webfetch`, `websearch`, `skill`, `task`, `subagent`, `todowrite`, `todoread`, `question`, `execute`, `lsp`, `codesearch`, `invalid`, `plan_enter`, `plan_exit` |
   | external | anything else: MCP tools and other tools the harness adds                                                                                                       |

2. **Where** the call happens is worked out:
   - write and read calls: the file in `filePath`, `file_path`, `path` or `notebook_path`, plus every file named
     in a patch (`*** Add File:`, `*** Update File:`, `*** Delete File:`);
   - shell calls: the working directory (the call's `workdir` or `cwd`, else the session's), every folder in
     `cd`, `pushd`, `Set-Location` and `git -C`, and every path-like argument (containing `/` or `\`, or
     starting with `~` or `.`; not a flag, a `KEY=value` or a URL). **Heredoc bodies are left out** (`cat <<EOF >
notes.md`): they are data, not commands; a heredoc fed to a shell (`bash <<EOF`, `ssh host <<EOF`) is kept.
     The files a command **writes** are worked out too: redirects (`>`, `>>`), `tee`, the target of `cp`, `mv`,
     `install`, `ln`, `rsync`, the files of `sed -i` and `perl -i`, and PowerShell `Set-Content`, `Out-File`,
     `Add-Content`; `exists:` and the `foreign-session` and `share-flip` checks use them;
   - other calls: the session's working directory.
3. Every rule, kernel first, then local, then personal, is tested. A rule matches when **all** the fields it
   gives match.
4. The strongest match wins: **deny > ask > allow**. Allow is the answer when nothing matches.
5. In an unattended run (`WHEELHOUSE_UNATTENDED=1`), ask becomes deny, with "Nobody is here to confirm, so it
   is refused in an unattended run." added to the reason. A sandbox (`WHEELHOUSE_SANDBOX=1`,
   [sandbox.md](sandbox.md)) is unattended too, except that the rules `policy/local.yaml` lists under
   `sandbox_pass:` do not match there: the sandbox's host confirms those calls itself.

Malformed tool input never fails the call: a rule that cannot be evaluated does not match. The reason the
agent sees ends in `[wheelhouse:<rule id>]`.

## Rule fields

| Field         | Values                                                                                                                 | Meaning                                                                                                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | text, unique across the files (a later file may reuse an id it disables)                                               | shown with the reason; used by `disable:` and signal targets (`rule:<id>`)                                                                                                                                                             |
| `decision`    | `deny` or `ask`                                                                                                        | what a match decides (allow is never a rule)                                                                                                                                                                                           |
| `reason`      | one sentence                                                                                                           | what the agent and the user see; say what to do instead                                                                                                                                                                                |
| `on`          | `shell`, `write`, `read`, `external`, `any` (default)                                                                  | which kind of call the rule applies to; `builtin` calls only match `any`                                                                                                                                                               |
| `command`     | JavaScript regex                                                                                                       | searched in a shell command (shell calls only)                                                                                                                                                                                         |
| `tool`        | JavaScript regex                                                                                                       | matched against the raw tool name                                                                                                                                                                                                      |
| `path`        | gitignore-style patterns (list or string)                                                                              | a target, relative to the `path:` repo it is in, else to the ops repo, else its file name ([repos.md](repos.md#protect) has the syntax)                                                                                                |
| `path_regex`  | JavaScript regex                                                                                                       | searched in a target's absolute path, with forward slashes                                                                                                                                                                             |
| `ignore_case` | `true`                                                                                                                 | `command`, `tool` and `path_regex` ignore case                                                                                                                                                                                         |
| `scope`       | `any` (default), `path-repo`, `ops-repo`, `ops-root`, `records`                                                        | `path-repo`: a target is inside a `path:` repo. `ops-repo`: a target is inside the ops repo. `ops-root`: the ops repo without `records/` and `wt/` (for a shell call, where it runs). `records`: the call works in or names `records/` |
| `when`        | `any` (default), `interactive`, `unattended`, `sandbox`                                                                | only in a session with a person there, only in an unattended run (`WHEELHOUSE_UNATTENDED=1`, or a sandbox), or only in a sandbox (`WHEELHOUSE_SANDBOX=1`)                                                                             |
| `exists`      | `true` or `false`                                                                                                      | the target exists (or does not). For a shell call the target is a file it writes, and `path`/`path_regex` are tested against those files. E.g. a file frozen once written: `path_regex` plus `exists: true`                            |
| `check`       | `protected-paths`, `write-verb`, `kernel-file`, `foreign-session`, `code-mode-write`, `share-flip`, `foreign-checkout`, `uncloned-repo`, `standing-worktree` | a built-in check (below); `uncloned-repo` and `standing-worktree` fill `{repo}` in the reason                                                                                                                                                                                                               |
| `locked`      | `true`                                                                                                                 | a later file cannot disable it. Meaningful in the kernel file                                                                                                                                                                          |

A rule must give at least one of `command`, `tool`, `path`, `path_regex` or `check`. Unknown keys, a bad regex,
a duplicate id or a wrong value are errors: the rules stop loading, and doctor reports it.

Regexes are JavaScript regular expressions. In YAML, single-quote them so backslashes stay literal, and write a
quote inside one as `''`.

### Built-in checks

| Check              | Matches                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protected-paths`  | a write to a path under a repo's `protect:`; or a shell command that modifies files (`rm`, `mv`, `cp`, `truncate`, `tee`, `chmod`, `chown`, `ln`, `dd`, `shred`, `install`, `sed -i`, `perl -i`, `>`, `Remove-Item`, `Move-Item`, `Set-Content`, `Out-File`) and names such a path                                                                                                                                                              |
| `write-verb`       | an external tool whose **function** name (after the server: `mcp__<server>__<fn>`, or `<server>_<fn>`) contains a writing verb as a word (`create`, `update`, `delete`, `send`, `post`, `publish`, `merge`, `deploy`, `comment`, `run`, `revoke`, `restore`, `rollback`, `promote`, `upsert`, ... ; camelCase is split). Servers that act on this machine only are left out: `opencode`, and names starting `chrome`, `playwright` or `browser` |
| `code-mode-write`  | an `execute` (Code Mode) script that calls `tools.<server>.<fn>(` (or the bracket forms) where the call would match `write-verb`; the reason names the call                                                                                                                                                                                                                                                                                     |
| `kernel-file`      | a write, in an ops repo, to a file `ops.lock` lists as managed or blocked                                                                                                                                                                                                                                                                                                                                                                       |
| `foreign-session`  | a write (with a write tool or from the shell) to an existing `records/*/*/sessions/NN-*.md` whose `author:` is not your handle                                                                                                                                                                                                                                                                                                                  |
| `share-flip`       | a write that puts `share: true` into a record's main file that is private or new (with a write tool, or a shell command that writes the file and holds `share: true`)                                                                                                                                                                                                                                                                           |
| `foreign-checkout` | a call on a folder outside the ops repo whose git `origin` is one of your `url:` repos: a personal clone, maybe stale. The reason names the standing worktree to use                                                                                                                                                                                                                                                                            |
| `uncloned-repo`    | a shell command running `wh repos sync <name>` (or `cli.ts repos sync <name>`) for a repo that is not cloned here yet (no mirror; in a sandbox, no standing clone), or that is not in `repos.yaml`. A repo already cloned is only fetched, so it does not match |
| `standing-worktree` | a change inside a standing worktree (`wt/<repo>/<default branch>`, marked standing in `.cache/wt/worktrees.json`): a write tool's file, a shell command's written files (redirects, `tee`, `cp`/`mv` targets, `sed -i`), the paths `rm`, `mv`, `touch`, `mkdir`, `chmod` and the like name, and the folder of a git call that changes a checkout (`add`, `commit`, `checkout`, `switch`, `reset`, `stash`, `rebase`, `merge`, `pull`, `rm`, ...) |

## policy/local.yaml

```yaml
rules:
  - id: no-prod-compose
    decision: ask
    on: shell
    command: '\bdocker\s+compose\b.*\s-f\s+\S*prod'
    reason: This is the production stack. Say what changes.

  - id: no-ticket-delete
    decision: deny
    on: external
    tool: "^jira_.*delete"
    ignore_case: true
    reason: Tickets are deleted by a person in the tracker, not from here.

disable: [sudo]
```

- `rules:` adds rules with the fields above. A rule cannot reuse an earlier rule's id unless it disables it.
- `disable:` lists earlier rule ids to switch off here. Locked rules stay on whatever it says.
- There is no allow rule. To loosen the guard rails, disable an unlocked rule and, if needed, add a narrower
  one in its place, even with the same id.
- `sandbox_pass:` lists ask rules (kernel or local, not locked) that a sandbox lets through, because its host
  asks a person itself (a chat bot showing Approve / Deny). Only `local.yaml` can list them; elsewhere they ask
  as usual. E.g. `sandbox_pass: [gh-write, gh-api-write, record-share]`.

## policy/personal.yaml

The same format, for you alone: gitignored, read last. Use it for what is true on your machine and nobody
else's, such as merging pull requests in a repo of your own:

```yaml
disable: [gh-merge]
rules:
  - id: gh-merge
    decision: deny
    on: shell
    command: '\bgh\b[^;&|\n]*\bpr\s+merge\b(?![^;&|\n]*--repo\s+me/my-tool\b)'
    reason: Merging is a person's call, made in the code host.
  - id: gh-merge-mine
    decision: ask
    on: shell
    command: '\bgh\b[^;&|\n]*\bpr\s+merge\b'
    reason: Your own repo; say what merges.
```

`wh policy list` shows which file each rule comes from.

## Testing your rules

`policy/tests.yaml` lists calls and the decision they should get. `wh policy test` runs them (exit 3 when one
fails), and doctor warns about a failing case, so a local rule keeps doing what you meant after an upgrade.

```yaml
cases:
  - command: docker compose -f prod.yml down
    expect: ask
    rule: no-prod-compose # optional: the rule that should decide
  - tool: read
    path: ~/homeserver/.env
    expect: ask
  - code: "await tools.jira.createIssue({})"
    expect: ask
```

`command` makes a shell call; `tool` with `path` a file call (`read` when no tool is given); `code` a Code Mode
script. `cwd` is relative to the ops repo (default: the ops repo). `mode: interactive|unattended|sandbox`
decides the call as in that kind of run (default: the run `wh policy test` is in).

## Kernel rules

From `policy/kernel.yaml` in this version. `wh policy list` prints the active set.

| id                                         | Decision | Locked | Matches                                                                                                                                                                                                                                  |
| ------------------------------------------ | -------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-force-push`                            | deny     | yes    | `git push` with `--force`, `--force-with-lease`, `--force-if-includes`, a short flag containing `f`, a `+refspec`, `--mirror` or `--prune`                                                                                               |
| `no-remote-branch-delete`                  | deny     | yes    | `git push` with `--delete`, `-d`, or a `:branch` refspec                                                                                                                                                                                 |
| `no-verify`                                | deny     | yes    | any `git` command with `--no-verify`, and `git commit -n`                                                                                                                                                                                |
| `hooks-path`                               | deny     | yes    | setting or unsetting `core.hooksPath` (`git config`, `git -c`): the git hooks scan commits and pushes; `wh doctor --fix` sets it                                                                                                         |
| `records-plain-pull`                       | deny     |        | `git pull` without `--rebase` in or naming `records/`: it would make merge commits; `wh record pull` rebases                                                                                                                             |
| `ops-branch-switch`                        | ask      |        | `git switch` or `git checkout` (not `-- <path>`, not `.`) run in the ops repo itself (not `records/` or `wt/`): the kernel, skills and rules load from it                                                                                |
| `records-raw-push`                         | deny     | yes    | `git push` working in or naming `records/`: it would publish private records; `wh record push` publishes the shared ones                                                                                                                 |
| `git-push`                                 | ask      |        | any `git push`                                                                                                                                                                                                                           |
| `repos-sync-named`                         | ask      |        | `wh repos sync <name>` (or `cli.ts repos sync <name>`), check `uncloned-repo`: only a first clone, which may be large (`size_hint`); a repo already cloned is fetched without asking |
| `wt-push`                                  | ask      |        | `wh wt push` (or `bun src/cli.ts wt push`): a worktree's branch goes to its remote                                                                                                                                                       |
| `discard-changes`                          | ask      | yes    | `git reset --hard`, `git clean`, `git checkout -- <path>`, `git checkout .`, `git restore` (not `--staged`), `git stash` (not `list` or `show`)                                                                                          |
| `stage-all-in-path-repo`                   | deny     |        | inside a `path:` repo: `git add -A`, `--all`, `-u`, `--update` or `.`, and `git commit -a`                                                                                                                                               |
| `gh-merge`                                 | deny     |        | `gh pr merge`, `gh api .../pulls/N/merge`, GraphQL `mergePullRequest` / `enablePullRequestAutoMerge`                                                                                                                                     |
| `gh-approve`                               | deny     |        | `gh pr review --approve`/`-a`/`--request-changes`/`-r`, `gh api .../reviews` with `event=APPROVE`/`REQUEST_CHANGES`, the GraphQL equivalent                                                                                              |
| `gh-write`                                 | ask      |        | `gh pr/issue/release/repo/workflow/run/secret/variable/label/gist/cache/project/ruleset/...` with a writing subcommand (`create`, `edit`, `comment`, `close`, `review`, `upload`, `delete`, ...)                                         |
| `gh-api-write`                             | ask      |        | `gh api` with a method other than GET, or `-f`/`-F`/`--field`/`--raw-field`/`--input`; `gh api graphql` with a `mutation`                                                                                                                |
| `http-write`                               | ask      |        | `curl`, `wget`, `xh` sending data (`-X POST/PUT/PATCH/DELETE`, `-d`, `--data*`, `--json`, `-F`, `-T`, `--post-data`) to anything but `localhost`; `http POST ...`; `Invoke-RestMethod`/`Invoke-WebRequest -Method Post/Put/Patch/Delete` |
| `recursive-delete`                         | ask      |        | `rm -r`, `rm -rf`, `rm --recursive` (any flag group with `r` or `R`)                                                                                                                                                                     |
| `recursive-delete-windows`                 | ask      |        | `Remove-Item ... -Recurse`, `rd /s`, `rmdir /s`, `del /s` (any case)                                                                                                                                                                     |
| `sudo`                                     | ask      |        | `sudo` at the start of a command or a line, or after `;`, `&`, `\|` or `(`                                                                                                                                                               |
| `find-everywhere`                          | ask      |        | `find ~`, `find $HOME`, `find /Users`, `find /home`, `find /`                                                                                                                                                                            |
| `unattended-by-hand`                       | ask      |        | in an interactive session, a command that sets `WHEELHOUSE_UNATTENDED`                                                                                                                                                                   |
| `sandbox-by-hand`                          | deny     | yes    | a command that sets `WHEELHOUSE_SANDBOX`, `WHEELHOUSE_AUTHOR`, `WHEELHOUSE_RECORD_META` or `WHEELHOUSE_CLONE_URL`                                                                                                               |
| `pipe-to-shell`                            | ask      |        | `curl`, `wget`, `iwr`, `Invoke-WebRequest`, `irm` or `Invoke-RestMethod` piped into `sh`, `bash` or `zsh`; anything piped into `iex`                                                                                                     |
| `container-destroy`                        | ask      |        | `docker` or `podman`: `system`/`volume`/`image`/`container`/`network`/`builder prune`, `volume rm`, `rm -f`/`--force`, `compose down`/`rm`                                                                                               |
| `credential-files-read`                    | deny     | yes    | reading `~/.ssh/id_*` (not `.pub`), `.aws/credentials`, `.netrc`, `.git-credentials`, `gh/hosts.yml`, `.docker/config.json`, `.kube/config`, `.vault-token`, or any `.pem`, `.key`, `.p12`, `.pfx` file                                  |
| `credential-files-shell`                   | ask      |        | a shell command naming one of those credential files (using `ssh -i` is fine; printing it is not)                                                                                                                                        |
| `credential-files-write`                   | deny     | yes    | writing under `.ssh/`, or to `.aws/credentials`, `.netrc`, `.git-credentials`, `gh/hosts.yml`, `.kube/config`, `.vault-token`                                                                                                            |
| `env-file-read`                            | ask      |        | reading `.env`, `.env.*` or `*.env`                                                                                                                                                                                                      |
| `protected-paths`                          | ask      | yes    | check `protected-paths`                                                                                                                                                                                                                  |
| `kernel-file-edit`                         | ask      |        | check `kernel-file`                                                                                                                                                                                                                      |
| `foreign-session`                          | ask      |        | check `foreign-session`                                                                                                                                                                                                                  |
| `foreign-checkout`                         | ask      |        | check `foreign-checkout`                                                                                                                                                                                                                 |
| `standing-worktree-write`                  | ask      |        | check `standing-worktree`: a standing worktree is read-only and refreshed by `wh sync`; make a worktree for changes (`wh wt new <repo>/<slug> --branch <name>`) |
| `frozen-baseline`, `frozen-baseline-shell` | deny     |        | a write (tool or shell) to an existing `records/workstreams/*/baseline.md`: frozen when session 02 started                                                                                                                               |
| `record-share`                             | ask      |        | `wh record share`: publishing is one way                                                                                                                                                                                                 |
| `share-flip`                               | ask      |        | check `share-flip`                                                                                                                                                                                                                       |
| `external-write`                           | ask      |        | external tools, check `write-verb`                                                                                                                                                                                                       |
| `code-mode-write`                          | ask      |        | check `code-mode-write`                                                                                                                                                                                                                  |

## Checking a call

`wh policy check` evaluates one call as the pre-tool hook would. Exit 0 for allow, 3 for ask or deny.

```sh
wh policy check --command "git push --force"
# deny: Force-pushing rewrites shared history. Push normally; if it is rejected, pull --rebase and push again. [no-force-push]

wh policy check --command "git add -A" --cwd ~/homeserver
# deny: This repo holds other uncommitted work. Stage only the files this session changed, by name. [stage-all-in-path-repo]

wh policy check --command "rm -rf build"
# ask: A recursive delete cannot be undone. Name what goes and why. [recursive-delete]

wh policy check --tool read --path ~/.ssh/id_ed25519
# deny: Credential files are never read by the agent. Use the tool that owns the credential. [credential-files-read]

wh policy check --tool edit --path src/cli.ts
# ask: This is a wheelhouse kernel file. ... [kernel-file-edit]

wh policy check --tool jira_create_issue
# ask: This tool changes something outside this machine. Show what will be written. [external-write]

wh policy check --code "await tools.jira.createIssue({ summary: 'x' })"
# ask: This Code Mode script calls a tool that changes something ... (tools.jira.createIssue) [code-mode-write]

wh policy check --tool read --path ~/homeserver/.env --json
# {"decision": "ask", "reason": "Env files often hold secrets. ... [wheelhouse:env-file-read]"}

wh policy check --command "git status"
# allow
```

Each ask and deny in a session also becomes a `guard` signal; an ask the user approved is counted, and a rule
whose asks were always approved shows as **consent** in `wh signal top --all` ([signals.md](signals.md)).

## Where the guard rails apply

Only in harnesses whose hooks call wheelhouse: OpenCode (the plugin), [Codex](hooks.md#codex) (trusted project hooks) and Claude Code (`.claude/settings.json`).
Elsewhere `AGENTS.md` states the same rules, but nothing enforces them. The guard rails are a safety net for an
agent that means well, not a sandbox: a command can be written in ways no pattern catches.
