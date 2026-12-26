import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./helpers/herdr.mjs";
import { isRemovedFolder, liveFolder, pickFolder } from "../mods/projects/folder.js";
import { buildProjects, spaceFolder } from "../mods/projects/model.js";
import { spaceFolder as newTabFolder } from "../mods/projects/target.js";

const { activeTarget } = await import("../mods/git-graph/main.js");

const TRASHED = "/home/me/code/app/.git/wt/trash/task-1798310624 (deleted)";
const GONE = "/home/me/worktrees/app/task (deleted)";
const space = { id: "s1", name: "s1", folder: "/home/me/code/app", machine: null, active: true, tabs: [{ id: "a", active: true }, { id: "b" }] };
const pane = (id, tab, cwd, extra = {}) => ({ pane: id, terminal: id, tab, cwd, branch: null, program: { name: "fish", key: "fish", shell: true }, ...extra });

test("maps a trashed worktree to its repository and drops other removed folders", () => {
  assert.equal(liveFolder(TRASHED), "/home/me/code/app");
  assert.equal(liveFolder(TRASHED.replace(" (deleted)", "/src")), "/home/me/code/app");
  assert.equal(liveFolder("C:\\code\\app\\.git\\wt\\trash\\task-1"), "C:\\code\\app");
  assert.equal(liveFolder(GONE), "");
  assert.equal(liveFolder("/home/me/code/app"), "/home/me/code/app");
  assert.deepEqual([TRASHED, GONE, "/home/me/code/app", null].map(isRemovedFolder), [true, true, false, false]);
});

test("picks the first folder that still exists", () => {
  assert.equal(pickFolder([GONE, "/home/me/code/b"], "/home/me/code/app"), "/home/me/code/b");
  assert.equal(pickFolder([GONE], "/home/me/code/app"), "/home/me/code/app");
  assert.equal(pickFolder([GONE]), "/home/me/worktrees/app/task");
  assert.equal(pickFolder([]), "");
});

test("a project keeps its name and its terminals keep theirs when the first folder is removed", () => {
  for (const removed of [TRASHED, GONE]) {
    const panes = [pane("p1", "a", removed), pane("p2", "b", "/home/me/code/app"), pane("p3", "b", "/home/me/code/app/src")];
    const [project] = buildProjects({ spaces: [space], panes, home: "/home/me" });
    assert.equal(project.name, "app");
    assert.equal(project.rootPath, "/home/me/code/app");
    assert.deepEqual(project.items.map(item => item.removed), [true, false, false]);
    assert.equal(spaceFolder(space, panes), "/home/me/code/app");
  }
});

test("new tabs never open in a removed folder", () => {
  assert.equal(newTabFolder(space, [pane("p1", "a", TRASHED, { focused: true })]), "/home/me/code/app");
  assert.equal(newTabFolder(space, [pane("p1", "a", GONE, { focused: true }), pane("p2", "b", "/home/me/code/other")]), "/home/me/code/other");
  assert.equal(newTabFolder(space, [pane("p1", "a", GONE, { focused: true })]), "/home/me/code/app");
});

test("the graph shows the repository of a removed worktree",  () => {
  globalThis.herdrStub.spaces = () => [space];
  for (const removed of [TRASHED, GONE]) {
    globalThis.herdrStub.panes = () => [pane("p1", "a", removed, { focused: true })];
    assert.deepEqual(activeTarget(), { cwd: "/home/me/code/app", machine: null });
  }
  globalThis.herdrStub.panes = () => [pane("p1", "a", "/x"), pane("p2", "a", "/y", { focused: true })];
  assert.equal(activeTarget().cwd, "/y");
});

test("the mods ship the same folder helper", () => {
  const read = mod => readFileSync(new URL(`../mods/${mod}/folder.js`, import.meta.url), "utf8");
  assert.equal(read("projects"), read("git-graph"));
});
