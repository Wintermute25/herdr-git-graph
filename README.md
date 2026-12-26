# herdr-git-graph

A [Herdr](https://herdr.app) layout that shows what your coding agents are doing, right on the Git graph.

![Projects on the left, an agent in the middle, the Git graph on the right](preview.png)

- **`projects`**: a sidebar that groups spaces by project, with their logos and live agent status. Right-click a project to choose its icon. With other machines connected, projects are grouped by machine.
- **`git-graph`**: a compact commit graph with worktrees, pending pushes and pulls, GitHub PR badges and the branch each agent is working on. Hover an agent in the sidebar and it lights up here. The `?` button explains every mark.
- **`worktree-close`**: when you close a tab with unfinished work, asks whether to resume, merge, keep or discard it.

## Install

You need Git and Herdr, opened at least once.

```sh
git clone https://github.com/Wintermute25/herdr-git-graph.git
cd herdr-git-graph
./install.sh
herdr-app do layout.switch --name git-graph
```

It adds one layout next to yours and links three mods. Your keys, theme, settings and other layouts are not touched. If a mod with one of those names already exists, it stops without changing anything. Keep the cloned folder: the links point to it.

- **Update:** `git pull`
- **Remove:** switch to another layout and run `./uninstall.sh`. A layout you edited is kept.

Optional tools: [GitHub CLI](https://cli.github.com) for PR badges, [Worktrunk](https://worktrunk.dev) for the merge button, and `rsvg-convert` or `resvg` for sharper SVG logos.

Tested on Linux with Herdr 0.1.21. macOS should work but is untested. There is no Windows installer.

## What it does on your computer

The mods run `git`, `gh`, `wt`, `hc` and small shell commands, on this computer and on the machines you connected in Herdr. **Fetch** contacts your Git remotes when you press it, and `gh` asks GitHub for pull requests. Nothing is sent anywhere else.

Nothing in your repositories is deleted unless you ask:

- **Merge** runs `wt merge`, which commits pending changes and merges the branch. The worktree stays.
- **Drop** and **Discard** delete the worktree, its branch and any uncommitted or ignored files. They ask for a second click.
- **Automatic tidying** is off. See the options below.

An icon you choose is saved on the machine that has the project, in `projects.json` and `data/projects-logos/` of its Herdr folder, so every machine connected to it shows the same one.

## Options

Both go in the `props` of the `git-graph` block, in `~/.config/herdr-app/layouts/git-graph.json`. They are off by default.

| Option | When `true` |
| --- | --- |
| `tidyWorktrees` | Removes linked worktrees with nothing unfinished: when you close their tab, after a merge, or after 30 minutes unused. When you close a tab or a worktree goes unused, one with ignored files that have no identical copy in the main checkout, such as an edited `.env`, is kept. A merge does not check for them |
| `skipPermissions` | The close dialog resumes Claude, Codex and Antigravity without permission prompts. The agent can then run commands without asking |

To change names, colors or icons by hand, create `~/.config/herdr-app/projects.json`:

```json
{
  "~/code/my-app": { "name": "My app", "color": "ansi5" }
}
```

## Test

```sh
npm test
```

Needs a Node.js version with `module.registerHooks`.

## License

[MIT](LICENSE)
