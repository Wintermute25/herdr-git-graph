#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
app=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}
mods="projects git-graph worktree-close"

if [ ! -d "$app" ]; then
    echo "Herdr config not found at $app. Open Herdr once, then run this again." >&2
    exit 1
fi

blocked=0
for mod in $mods; do
    target="$app/mods/$mod"
    if [ -L "$target" ] && [ "$(readlink "$target")" = "$repo/mods/$mod" ]; then
        continue
    fi
    if [ -e "$target" ] || [ -L "$target" ]; then
        echo "Already exists and is not from this copy: $target" >&2
        blocked=1
    fi
done
if [ "$blocked" -eq 1 ]; then
    echo "Nothing was changed. Move those folders away and run this again." >&2
    exit 1
fi

mkdir -p "$app/mods" "$app/layouts"
for mod in $mods; do
    target="$app/mods/$mod"
    [ -L "$target" ] || ln -s "$repo/mods/$mod" "$target"
    echo "Linked $target"
done

layout="$app/layouts/git-graph.json"
if [ -e "$layout" ] || [ -L "$layout" ]; then
    echo "Kept your existing $layout"
else
    cp "$repo/layouts/git-graph.json" "$layout"
    echo "Added $layout"
fi

echo "Done. Show it with: herdr-app do layout.switch --name git-graph"
