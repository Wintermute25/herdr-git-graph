# Git graph: recipe

A Herdr layout for running several coding agents on the same repositories and seeing which branch each one is on. This is the brief to build it from scratch; the files here are one build of it.

## The window

- Left: a list of projects, with their agents and terminals under each one.
- Middle: tabs and panes, as in the default layout, with Files and Changes on demand.
- Right: the Git graph of the repository the focused terminal is in.

## `projects`, the sidebar

- One card per space, named after its repository. Find the repository with `git rev-parse --git-common-dir`, so a linked worktree shows under its main project.
- Logo: the first favicon, icon or logo file in the repository, cached at 64 px. Without one, a colored tile with the first letter. Right-click to choose an image or go back to the automatic one.
- Each agent shows its icon, title, branch when it is not `main` or `master`, time in its state, and a mark: working, needs you, done or idle. A folded project keeps small marks of what is inside.
- With other machines connected, group the projects by machine. An offline machine is faded, says so and is not queried. A chosen icon is stored on the machine that has the project.
- Keep it quiet: at most 4 lookups at once per machine, longer waits after each failure, no polling while the window is hidden, and no redraw when nothing changed.

## `git-graph`, the graph

- One lane per branch with curved merges, newest first, loading more on scroll. Click a commit for its files and details.
- A strip on top shows how many commits wait to be pushed or pulled. A cloud marks where the remote is.
- Agents sit on their branch with the same marks as the sidebar. Hovering an agent in one lights it up in the other, through a shared value.
- Linked worktrees come first, with their commits ahead and unfinished work. Draw paused rebases, merges, cherry-picks, reverts and bisects, commits on no branch, and stashes.
- Show relations between branches: shared commits, a branch already inside another, and files changed on both sides.
- `?` opens a legend with every mark.

## `worktree-close`, the dialog

- Opens when a tab closes and its worktree has uncommitted changes, commits that are not merged, or a paused operation.
- Choices: resume with an agent, merge, keep, or discard. Discard needs a second click.

## Rules

- Never delete work by default. Removing clean worktrees (`tidyWorktrees`) and starting agents without permission prompts (`skipPermissions`) are `props` of the `git-graph` block and are off.
- Before tidying a worktree, check for uncommitted changes, unmerged commits, paused operations and ignored files that exist nowhere else. When unsure, keep it.
- Pass file names, branch names and anything from another machine as arguments, never inside a shell script.
- Use the theme's colors so it works in light and dark.
