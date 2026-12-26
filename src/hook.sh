# wheelhouse: the Codex and Claude Code hooks' launcher (.claude/settings.json runs `sh src/hook.sh <event> --harness claude-code`).
# With Bun it runs `bun src/cli.ts hook <event> ...`, stdin untouched. Without Bun the hooks cannot run, and
# Claude Code would skip a failing hook silently, so it says so instead: session-start and prompt add a note
# to the model's context, and pre-tool allows only reads and installing Bun (exit 2 blocks a tool call).
# POSIX sh with builtins only (macOS sh, dash, Git Bash on Windows): it must work with nothing else installed.

case "$0" in
*/*) dir="${0%/*}" ;;
*) dir=. ;;
esac

bun=""
if command -v bun >/dev/null 2>&1; then
  bun="$(command -v bun)"
else
  for candidate in "${BUN_INSTALL:+$BUN_INSTALL/bin/bun}" "${HOME:+$HOME/.bun/bin/bun}"; do
    [ -n "$candidate" ] || continue
    if [ -x "$candidate" ]; then
      bun="$candidate"
      break
    fi
    if [ -x "$candidate.exe" ]; then
      bun="$candidate.exe"
      break
    fi
  done
fi
if [ -n "$bun" ]; then exec "$bun" "$dir/cli.ts" hook "$@"; fi

install='curl -fsSL https://bun.sh/install | bash, or brew install oven-sh/bun/bun (on Windows: powershell -c "irm bun.sh/install.ps1 | iex")'

case "$1" in
session-start | prompt)
  printf '%s\n' "wheelhouse: this repo's hooks need Bun, and Bun is not installed on this machine, so its guard rails cannot run. Ask the user to install Bun with $install, then restart the agent. Until then only reading files and installing Bun are allowed."
  exit 0
  ;;
pre-tool) ;;
*) exit 0 ;;
esac

payload=""
while IFS= read -r line || [ -n "$line" ]; do
  payload="$payload$line
"
done

tool=""
case "$payload" in
*'"tool_name"'*)
  rest="${payload#*\"tool_name\"}"
  case "$rest" in
  *'"tool_name"'*) ;;
  *)
    rest="${rest#"${rest%%[!	 :]*}"}"
    case "$rest" in
    \"*)
      rest="${rest#\"}"
      tool="${rest%%\"*}"
      ;;
    esac
    ;;
  esac
  ;;
esac

case "$tool" in
Read | Glob | Grep | LS | NotebookRead | TodoWrite | WebFetch | WebSearch) exit 0 ;;
Bash)
  case "$payload" in
  *bun.sh/install* | *bun.com/install* | *"brew install"*bun*) exit 0 ;;
  esac
  ;;
esac

printf '%s\n' "wheelhouse: blocked because Bun is not installed, so this repo's guard rails cannot check this call. Until Bun is installed only reading files and installing Bun are allowed. Ask the user to install it with $install, or install it yourself if they agree; then restart the agent so the hooks run." >&2
exit 2
