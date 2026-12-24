# herdr-git-graph

Mods for [Herdr](https://herdr.app) that show what your coding agents are doing, right on the Git graph.

- **`git-graph`**: a compact commit graph with worktrees, pending pushes and pulls, GitHub PR badges and the branch each agent is working on. The `?` button explains every mark.
- **`projects`**: a sidebar that groups spaces by project, with detected logos and live agent status. Hover an agent and it lights up in the graph.
- **`worktree-close`**: when you close a tab with unfinished work, asks whether to resume, merge, keep or discard it.

## Status

Tested on Linux with Herdr 0.1.21. `install.sh` is meant for macOS too, but that is untested. There is no Windows installer yet.

## Requirements

- Herdr, opened at least once
- Git
- Optional: [GitHub CLI](https://cli.github.com) for PR badges, [Worktrunk](https://worktrunk.dev) for merging, and `rsvg-convert`, `resvg` or ImageMagick for SVG logos

## Install

```sh
git clone https://github.com/Wintermute25/herdr-git-graph.git
cd herdr-git-graph
./install.sh
herdr-app do layout.switch --name git-graph
```

The installer links three mods and adds one layout. If a mod with the same name already exists, it stops without changing anything. Keep the cloned folder: the links point to it.

To update, run `git pull`. To remove it, switch to another layout and run `./uninstall.sh`. A layout you edited is kept.

## What it can change in your repositories

Nothing is deleted automatically by default.

- **Merge** runs `wt merge`, which commits pending changes and merges the branch. The worktree stays.
- **Drop** and **Discard** delete the worktree, its branch and any uncommitted or ignored files. They ask for a second click.
- **Automatic tidying** is off. With `tidyWorktrees` on, it removes linked worktrees with nothing unfinished, when you close their tab or after 30 minutes unused. Worktrees with ignored files that have no identical copy in the main checkout, such as an edited `.env`, are kept. Rebuildable folders like `node_modules` do not count.

## Options

Both live in the `props` of the `git-graph` block, in `~/.config/herdr-app/layouts/git-graph.json`, and are off by default.

| Option | When `true` |
| --- | --- |
| `tidyWorktrees` | Removes linked worktrees with nothing unfinished, as described above |
| `skipPermissions` | The close dialog resumes Claude, Codex and Antigravity with the flag that skips their permission prompts. The agent can then run commands without asking |

## Test

```sh
npm test
```

Needs a Node.js version with `module.registerHooks`.

## License

[MIT](LICENSE)
