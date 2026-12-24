#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
app=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}

for mod in projects git-graph worktree-close; do
    target="$app/mods/$mod"
    if [ -L "$target" ] && [ "$(readlink "$target")" = "$repo/mods/$mod" ]; then
        rm "$target"
        echo "Removed $target"
    fi
done

layout="$app/layouts/git-graph.json"
if [ -f "$layout" ]; then
    if cmp -s "$layout" "$repo/layouts/git-graph.json"; then
        rm "$layout"
        echo "Removed $layout"
    else
        echo "Kept $layout because you changed it"
    fi
fi
