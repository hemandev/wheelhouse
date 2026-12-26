# Skills

A skill is a folder holding a `SKILL.md` (front matter with `name` and `description`, then instructions) and
anything it needs: scripts, references, examples. Harnesses load skills from several places; wheelhouse finds
them all, checks them, and installs the ones that come from elsewhere.

## Where skills live

| Scope | Folders                                                                                                              | Source shown by `wh skills list` |
| ----- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| ops   | `.agents/skills/` in the ops repo (`.claude/skills` links to it for Claude Code, on macOS and Linux)                 | `kernel`, `registry` or `local`  |
| repo  | `<repo>/.agents/skills/` and `<repo>/.claude/skills/` for each `path:` repo                                          | `repo`                           |
| user  | `~/.agents/skills/`, `~/.claude/skills/`, `$XDG_CONFIG_HOME/opencode/skills/` (default `~/.config/opencode/skills/`) | `user`                           |

In the ops repo, a skill is **kernel** when `ops.lock` lists it (shipped and upgraded with wheelhouse),
**registry** when `skills.yaml` lists it (installed by `wh skills sync`), and **local** otherwise (yours).
Folders reached twice through a link are counted once.

Skills in `url:` repos (mirrored or not) are not folders the harness or `wh skills list` sees; the
[skill index](#the-skill-index) reads them, and `wh ui`'s Skills pane shows them from it.

## The skill index

Every repo you steer may hold skills (`.agents/skills/`, `.claude/skills/`) that the agent never hears about
unless it already decided to work in that repo: an alert about client error tracking stays in the ops repo, and
the client's own observability skill goes unused. The skill index fixes that: one entry per skill in every repo of
`repos.yaml` and `repos.local.yaml` (its name, description and folder), and the prompt hook suggests the ones a
prompt likely needs.

| Repo kind                         | Read from                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `path:`                           | its folder on disk                                                                                     |
| `url:` with a mirror              | the mirror's default branch, at its latest fetch (no worktree needed; local, fast)                     |
| `url:` with no mirror (on-request) | a shallow, blobless copy of its skill folders only, in the per-user state folder (`skill-sources/`); `--fetch` |

It lives in **`.cache/skills.index.json`** (gitignored): per machine, like the mirrors and the
`repos.local.yaml` it reads. A sandbox has no mirrors and builds none; its host may put an index there (a bot
building its runtime image, say), and the hook reads it when it is there.

**When it is refreshed:**

- **`wh sync`** (session start runs it every `sync.every`): right after the mirrors are fetched; on-request repos
  with no mirror once a day.
- **A repo added to or removed from the map**: session start sees the difference and indexes the new repos in the
  background (on-request ones with a small fetch), and drops removed ones.
- **By hand:** `wh skills index [repos...] [--fetch]`.
- **Doctor** checks it is up to date, offline: no index yet, a repo never read, a mirror that moved since the
  index read it, a `path:` repo read more than a day ago, an on-request repo fetched more than two days ago, or a
  read that failed. `wh doctor --fix` refreshes it from the folders and mirrors (with `--online`, the on-request
  repos' small fetch too).

**Suggestions** (`wh skills find "<text>"`, and the prompt hook's "Likely skills"): offline keyword scoring, no
model. A word counts for more the fewer skills use it, a word of the skill's name counts double, a quoted trigger
phrase in its description ("check the logs") found in the prompt counts most, and words after "Do NOT use" or
"Not for" count against it. The likely repo's skills get a small boost. At most three, only clear matches, never
the ops repo's own skills (the harness lists those). Each says where to read it: its folder, the standing worktree,
`wh repos show <repo> <path>`, or in a sandbox the `wh repos sync <repo> --path <folder>` that fetches it. Write
descriptions that name the situations and the words people use ("Use when ... 'error rate for X'") and say what a
skill is not for: that is all the index matches on.

## Precedence

For how work is done inside a repo, **the repo's own skills come first**, then the ops repo's, then
user-level ones. `AGENTS.md` and the brief tell the agent to read a repo's skills before working there.

The same skill name in the ops repo and at user level (or twice at user level) loads twice or shadows one
copy, depending on the harness; `wh doctor` warns about it. When every copy has the same content (`SOURCE.md`
and `LICENSE` aside) it is only a note that names the user-level copy to remove. Keep one copy: the ops repo's is pinned and
shared, a user-level one is yours alone. A user-level skill that is only about one repo belongs in that repo's
`.agents/skills/`.

## Front matter

```markdown
---
name: telemetry
description: Query logs and metrics for the home server's services - which store answers which question, and
  ready-made queries. Use for "check the logs", "error rate", "why is X slow". Not for changing dashboards.
metadata:
  wheelhouse:
    provides: telemetry
    requires: [bin:logcli, config:telemetry.loki_url]
    check: logcli --version
---
```

| Field                 | Required | Meaning                                                        |
| --------------------- | -------- | -------------------------------------------------------------- |
| `name`                | yes      | the same as the folder name                                    |
| `description`         | yes      | what it does and when to use it; harnesses choose skills by it |
| `metadata.wheelhouse` | no       | what doctor needs to know (below)                              |

Doctor reports a missing `name`, a `name` that differs from the folder, a missing `description`, and front
matter that does not parse. For user-level skills these are `info`; elsewhere `warn`.

### metadata.wheelhouse

| Key        | Meaning                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provides` | capabilities the skill gives, by the names `MANUAL.md` uses under `tools:` (`chat`, `tracker`, `docs`, `code-host`, `telemetry`, `alerts`, `notes`). Doctor's context section counts such a tool as connected |
| `requires` | what must be present, each as `kind:what` (below). A list or a comma-separated string                                                                                                                         |
| `check`    | a read-only command doctor runs (10-second limit, in the ops repo, via `sh -c` or `cmd /c`); exit 0 means ready                                                                                               |

| Requirement     | Met when                                                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bin:<name>`    | `<name>` is on `PATH`                                                                                                                                                                                     |
| `mcp:<server>`  | an enabled MCP server of that name (any case) is configured: OpenCode's `opencode.json[c]` in the ops repo, its `.opencode/`, or the global OpenCode config; or Claude Code's `.mcp.json` in the ops repo |
| `config:<key>`  | the dotted key has a value in `config.yaml` or `config.local.yaml`                                                                                                                                        |
| `env:<VAR>`     | the environment variable is set and not empty                                                                                                                                                             |
| `file:<path>`   | the path exists, relative to the ops repo                                                                                                                                                                 |
| `secret:<name>` | you have stored it with `wh secret store <name>`, and the file is safe to read ([commands.md](commands.md#secret))                                                                                        |

Doctor checks requirements and runs `check` for every skill except user-level ones, and reports `<skill> needs
<missing>` or ``<skill>: `<check>` failed``. After its first run, doctor also notes each new skill, and
suggests adding `metadata.wheelhouse` when a new skill declares nothing.

## skills.yaml

Yours (seeded). Lists skills installed from elsewhere into `.agents/skills/<name>/`. Your own skills need no
entry: put them in `.agents/skills/` directly.

```yaml
skills:
  grilling:
    from: git
    url: https://github.com/mattpocock/skills
    path: skills/productivity/grilling
    ref: main
    license: LICENSE
  acme:
    from: command
    run: acme skill
    requires: [bin:acme]
    optional: true
```

The key is the skill's name: lowercase letters, digits and dashes.

| Field      | For               | Meaning                                                       |
| ---------- | ----------------- | ------------------------------------------------------------- |
| `from`     | all               | `git` or `command`                                            |
| `url`      | git, required     | the repo to fetch from                                        |
| `path`     | git, required     | the skill's folder in that repo; must hold a `SKILL.md`       |
| `ref`      | git               | branch, tag or commit to follow (default `HEAD`)              |
| `license`  | git               | a file in that repo, copied into the skill as `LICENSE`       |
| `run`      | command, required | a command that prints a whole `SKILL.md` (front matter first) |
| `requires` | all               | requirements as above; a missing `bin:` skips the install     |
| `optional` | all               | `true`: a skipped install is `info`, not a warning            |

**Declining defaults.** When an upgrade brings a new default skill you do not want (or use from elsewhere), list it
under `declined:`, next to `skills:`. Upgrades and doctor then stop suggesting it. A default whose name is already
installed anywhere (your own skill, or a user-level one) is not suggested either.

```yaml
declined: [writing-for-agents]
```

Installing replaces the folder and adds a `SOURCE.md` saying where it came from and not to edit it there. Git
sources are cloned bare into the per-user state folder (`skill-sources/`).

### The default entries

| Skill                | From                                                                       | For                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grilling`           | mattpocock/skills `skills/productivity/grilling`                           | stress-test a plan or decision, one question at a time                                                                                                         |
| `research`           | mattpocock/skills `skills/engineering/research`                            | facts from primary sources                                                                                                                                     |
| `code-review`        | mattpocock/skills `skills/engineering/code-review`                         | review a diff                                                                                                                                                  |
| `diagnosing-bugs`    | mattpocock/skills `skills/engineering/diagnosing-bugs`                     | reproduce, minimise, fix a hard bug                                                                                                                            |
| `writing-for-agents` | mattpocock/skills `skills/productivity/writing-for-agents`                 | writing what agents read: a skill, `AGENTS.md`, a doc behind a pointer                                                                                         |
| `write-a-skill`      | mattpocock/skills `skills/productivity/write-a-skill`, pinned at `62f43a1` | creating a new skill step by step: requirements, `SKILL.md`, bundled files, a review. Retired upstream after that commit, so `wh skills update` keeps it there |

All are MIT licensed; each installs with its `LICENSE`. browse (the user's logged-in browser) is not listed: since
browse 0.4 its MCP server brings the skill, so `browse install` is all it needs.

## skills.lock

Generated by `wh skills sync` and `wh skills update`; commit it. JSON:

```json
{
  "lock": 1,
  "skills": {
    "grilling": {
      "from": "git",
      "url": "https://github.com/mattpocock/skills",
      "path": "skills/productivity/grilling",
      "ref": "main",
      "commit": "<40-hex commit>",
      "files": "<sha256 of the installed folder>"
    },
    "acme": {
      "from": "command",
      "run": "acme skill",
      "output": "<16-hex hash of the output>",
      "files": "<sha256>"
    }
  }
}
```

`files` hashes every file in the folder (paths and contents, line endings normalised), so a local edit is
detected.

## Commands

| Command                                 | Does                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `wh skills list [--json]`               | every skill everywhere, with source, scope and problems; then `skills.yaml` entries that are not ok                                  |
| `wh skills sync [names...] [--force]`   | git entries: install the commit `skills.lock` pins (the newest of `ref` when not yet locked). Command entries: run the command again |
| `wh skills update [names...] [--force]` | the same, but git entries move to the newest commit of `ref`                                                                         |
| `wh skills outdated`                    | online: which entries have something newer                                                                                           |
| `wh skills index [repos...] [--fetch]`  | the [skill index](#the-skill-index): read every repo's skills (or the named repos'); `--fetch` reads on-request repos too         |
| `wh skills find "<text>"`               | the indexed skills a task likely needs, with the matched words and where to read each                                               |

The state of each `skills.yaml` entry, in `wh skills list` and doctor:

| State   | Meaning                                                   | Fix                                                                             |
| ------- | --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ok      | installed as locked                                       |                                                                                 |
| missing | not installed, or not in `skills.lock`                    | `wh skills sync` (or `wh doctor --fix`)                                         |
| changed | `skills.yaml` changed since it was installed              | `wh skills sync` (or `wh doctor --fix`)                                         |
| edited  | the folder differs from what was installed; sync skips it | `--force` to replace it, or copy it into a skill of your own under another name |
| skipped | a `bin:` requirement is missing                           | install the tool, then sync                                                     |

`wh ops new` runs a sync after creating the ops repo. The background `wh sync` checks for updates once a day, and
doctor shows them as `info` with `wh skills update <name>` as the fix.
