#!/bin/sh
# Starts Retro. The hub job, the session hook and the app all come through here.
# `--script FILE ARGS` runs another Python file with the same Python (taking over an older install).

# The real folder behind `current`: a run keeps its version while an update switches the link.
here=$(cd -P "$(dirname "$0")" && pwd) || exit 1
# Lydra's own `tools/retro.sh` names its folder; without it, this package lies three folders below it.
tools=${LYDRA_TOOLS:-$(cd -P "$here/../../.." && pwd)}

export RETRO_HOME="${LYDRA_RETRO_HOME:-$tools/retro-data}"
# retro.py quotes it where it prints it.
export RETRO_COMMAND="$tools/retro.sh"
export RETRO_SKILL=retro:retro
export RETRO_AUTOMATION_CLAUDE="$tools/claude"
export RETRO_CODEX="$tools/codex"
export RETRO_GEMINI="$tools/gemini"
export RETRO_AGY="$tools/agy"
# The app's own command line tool, for notices: not everyone installs the `lydra` command.
export RETRO_LYDRA="$tools/lydra"
# Codex has no Claude skills: the prompt names this folder.
export RETRO_SKILL_DIR="$here/skills/retro"
# lydrad gives a job no useful PATH.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

# The log a notice opens. Never into an older install's folder, which is only read.
if [ -z "$LYDRA_RETRO_HOME" ] && [ -d "$RETRO_HOME/state" ]; then
  exec 2>>"$RETRO_HOME/state/retro.log"
fi

script=$here/retro.py
if [ "$1" = --script ]; then
  script=$2
  shift 2
fi

# The Python that Lydra downloaded for this package. An Intel one also runs on Apple silicon.
python=$(sed -n 's/.*"id": *"\([^"]*\)".*/\1/p' "$here/python.json" 2>/dev/null)
for arch in "$(uname -m)" x86_64; do
  bin="$tools/python/$python-$arch/bin/python3"
  [ -x "$bin" ] && exec "$bin" "$script" "$@"
done
command -v uv >/dev/null 2>&1 && exec uv run --script "$script" "$@"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 14))' >/dev/null 2>&1 && exec python3 "$script" "$@"
echo "Retro needs Python 3.14 or newer, or uv." >&2
exit 1
