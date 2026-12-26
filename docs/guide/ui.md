# The dashboard: `wh ui` and `wh status`

Two ways to see your ops repo at a glance: `wh status` prints a table and exits; `wh ui` is an interactive
terminal dashboard. Both use the same data; the UI gets all of it from `wh dashboard --json`.

## wh status

```text
$ wh status
CHG  ↑↓  CHECKOUT                 BRANCH        STATE   AGE  PATH
0        homelab-ops              main                  2h   ~/homelab-ops
3        homeserver               main                  1d   ~/homeserver
0    ↑2  dotfiles                 main                  5d   ~/dotfiles
1        homeserver ▸ hs-backups  backup-mount  rebase  1h   ~/src/hs-backups
```

Every checkout: the ops repo, each `path:` repo, and every git worktree of each. CHG counts changed and
untracked files; ↑↓ is ahead/behind the upstream branch; STATE shows a merge or rebase in progress. `--dirty`
keeps only checkouts with something to look at; `--json` is for scripts and agents.

## wh ui

```sh
wh ui
```

Needs a real terminal; in a script or an agent's shell it refuses and points to `wh status --json` and
`wh dashboard --json`. The first run asks to install the UI's dependencies (OpenTUI) into `ui/`.

**Press `?` inside it for the keys**: that help is the reference, and the list below is a summary of it.

The screen has a header (the ops repo, its mode and kernel version, and when it last refreshed), tabs with a
badge for what needs a look (`Repos ●3`: three checkouts with changes; `Doctor ✗1 !2`: one failure, two
warnings), the pane, and a footer with the keys. Each row starts with a status mark in its colour: `✓` fine,
`●` has changes or is open, `!` needs a look, `✗` failing, `◌` gone quiet, `○` not tracked. On a wide terminal
the selected item's details sit beside the list, on a narrower one below it; a small terminal gets plain lines.

| Pane (keys `1`-`6`, `tab`) | Shows                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home                       | tiles with the counts (checkouts with changes, open and quiet records, ready signals, doctor problems), the manual's "In short", open work with each record's next step, what needs attention (doctor problems with their fix), notes |
| Repos                      | every checkout on disk and its git state: the ops repo, standing and pinned worktrees, path repos (`a` adds the url repos not cloned here, dim; the `records` checkout is the Records pane's) |
| Records                    | investigations and workstreams, with their next step                                                                                                                                                                                  |
| Signals                    | signal clusters, ready first                                                                                                                                                                                                          |
| Skills                     | every skill, registry state, duplicates                                                                                                                                                                                               |
| Doctor                     | the last doctor report                                                                                                                                                                                                                |

| Key                                               | Does                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `up`/`down`, `j`/`k`, `home`/`end`, `pgup`/`pgdn` | move                                                                                           |
| `/`                                               | filter the list (enter keeps it, esc clears it)                                                |
| `enter`                                           | Repos: lazygit in that checkout · Records: open the record · Skills: open its `SKILL.md`       |
| `e`                                               | open in `ui.editor`, else `$VISUAL` or `$EDITOR`, else the system default app (Home: `MANUAL.md`); see below |
| `g`                                               | lazygit (Repos: that checkout; elsewhere: the ops repo); a shell when lazygit is not installed |
| `s`                                               | a shell in the item's folder                                                                   |
| `o`                                               | the folder in your file manager                                                                |
| `c`                                               | Records: start OpenCode with "continue <slug>"                                                 |
| `space`                                           | mark a row (Repos, Records); batch keys then act on every marked row, else on the selected one |
| `t`                                               | Records: mark `wh record tidy`'s suggestions, with the counts in the status line               |
| `y`                                               | copy: Records an agent prompt for the marked records, Repos their folder paths                 |
| `a`                                               | Records: archive the marked (`wh record status … archived`) · Repos: the repos not cloned here too · Doctor: ok checks too |
| `p`                                               | Records: park the marked (`wh record status … paused`)                                         |
| `K`                                               | Records: keep the marked 14 days (`wh record snooze`)                                          |
| `x`                                               | Repos: remove the marked worktrees (`wh wt rm`, to the 30-day trash)                           |
| `d`                                               | Repos: only checkouts with changes                                                             |
| `r`                                               | refresh now (Doctor: rerun doctor)                                                             |
| `?`                                               | help                                                                                           |
| `q`, `esc`                                        | quit (`esc` first clears the filter, then the marks)                                           |

Closing a record is deliberately not among the batch keys: `y`'s prompt hands that to an agent, so the
Outcome or Conclusion gets drafted and shown before anything is `done`. The `--pick` mode ignores marks.

It also refreshes on its own every few seconds, and at once when something under `records/` changes.

The Repos pane lists what is on disk; its title says how many of all are shown (`Repos · 31 of 55`). A url repo
nobody cloned here (`clone: on-request`, say) is hidden until `a`, then shows dim as "not cloned" (`wh repos
sync <name>` clones it); a repo with pinned worktrees but no standing one shows as "worktrees only" above them.
A red `✗ missing` is a checkout that should be there and is not: a path repo's folder, or a worktree whose folder
went.

## Your editor

`e` opens the selected file or folder in `ui.editor` when it is set, else `$VISUAL`, else `$EDITOR`, else the
system's default app. It is per person, so it goes in `config.local.yaml`:

```yaml
ui:
  editor: zed            # or nvim, code -n, "/Applications/My Editor" -w
  editor_mode: auto      # terminal | gui | auto
```

With `auto` (the default) a known GUI editor (zed, code, cursor, windsurf, subl, JetBrains IDEs, `open -a ...`)
starts in its own window and the dashboard stays; anything else (nvim, vim, nano, hx, `emacs -nw`) takes the
terminal until you quit it. `gui` or `terminal` says which for an editor `auto` does not know.

## Jump to a checkout: --pick

`wh ui --pick` opens the UI in pick mode: `enter` on a checkout (Repos) or a record (Records) chooses it, the
UI exits, and `wh` prints that folder. A shell function turns that into a `cd`:

```sh
# ~/.zshrc or ~/.bashrc
wcd() {
  local dir
  dir="$(wh ui --pick)" && [ -n "$dir" ] && cd "$dir"
}
```

```powershell
# PowerShell profile
function wcd { $d = wh ui --pick; if ($d) { Set-Location $d } }
```

## In a terminal multiplexer

Open the dashboard as a floating popup that closes when you quit it.

tmux (3.2 or newer), in `~/.tmux.conf`:

```text
bind-key W display-popup -E -w 90% -h 90% "wh ui"
```

herdr, in its `config.toml`:

```toml
[[keys.command]]
key = "prefix+w"
type = "popup"
command = "wh ui"
description = "wheelhouse"
width = "90%"
height = "90%"
```

Both need `wh` on the `PATH` the multiplexer uses: run `wh setup shim` once.

## For scripts and agents

`wh dashboard --json` returns everything the UI shows in one object: the ops repo, the manual's "In short" and
tools, checkouts, records (with next steps and whether they are quiet), signal clusters, skills and registry
state, duplicates, the cached doctor report, and pending notes. The UI never reads files on its own, so what
you script against is exactly what it shows. Fields: [reference/commands.md](../reference/commands.md#dashboard).
