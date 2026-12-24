import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./helpers/herdr.mjs";

const { default: Dialog } = await import("../mods/worktree-close/main.js");
const { default: GitGraph } = await import("../mods/git-graph/main.js");

function resume(index, extra) {
  globalThis.herdrStub.commands = [];
  globalThis.herdrStub.props = { path: "/w/task", branch: "task", ...extra };
  new Dialog().resumeWith(index, globalThis.herdrStub.props);
  return globalThis.herdrStub.commands[0].options.argv;
}

test("agents resume with their normal permission prompts", () => {
  assert.deepEqual([0, 1, 2].map(index => resume(index, {})), [["claude"], ["codex"], ["agy"]]);
  assert.deepEqual(resume(0, { skipPermissions: "yes" }), ["claude"]);
});

test("agents skip permission prompts only when asked to", () => {
  assert.deepEqual([0, 1, 2].map(index => resume(index, { skipPermissions: true })), [
    ["claude", "--allow-dangerously-skip-permissions"],
    ["codex", "--yolo"],
    ["agy", "--dangerously-skip-permissions"],
  ]);
});

test("the graph hands its own setting to the dialog", () => {
  for (const [value, expected] of [[true, true], [undefined, false], ["true", false]]) {
    globalThis.herdrStub.dialogs = [];
    globalThis.herdrStub.props = { skipPermissions: value };
    const view = new GitGraph();
    view.worktrees = [{ path: "/r", isPrimary: true }];
    view.repoRoot = "/r";
    view.openWorktreeReview({ path: "/w/task", branch: "task" });
    assert.equal(globalThis.herdrStub.dialogs[0].skipPermissions, expected);
  }
});

test("the shipped layout leaves both options off", () => {
  const layout = readFileSync(new URL("../layouts/git-graph.json", import.meta.url), "utf8");
  assert.match(layout, /"tidyWorktrees": false/);
  assert.match(layout, /"skipPermissions": false/);
  assert.doesNotMatch(layout, /accounts/);
});
