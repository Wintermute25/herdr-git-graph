import test from "node:test";
import assert from "node:assert/strict";
import "./helpers/herdr.mjs";

const { default: Dialog } = await import("../mods/worktree-close/main.js");
const { default: GitGraph } = await import("../mods/git-graph/main.js");

function resume(index, extra) {
  const commands = [];
  globalThis.herdrStub.run = (command, options) => commands.push({ command, options });
  globalThis.herdrStub.propsValue = { path: "/w/task", branch: "task", ...extra };
  new Dialog().resumeWith(index, globalThis.herdrStub.propsValue);
  assert.equal(commands[0].command, "tab.new");
  assert.equal(commands[0].options.folder, "/w/task");
  return commands[0].options.argv;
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
    globalThis.herdrStub.propsValue = { skipPermissions: value, tidyWorktrees: value };
    const view = new GitGraph();
    view.worktrees = [{ path: "/r", isPrimary: true }];
    view.repoRoot = "/r";
    view.openWorktreeReview({ path: "/w/task", branch: "task" });
    assert.equal(globalThis.herdrStub.dialogs[0].skipPermissions, expected);
    assert.equal(globalThis.herdrStub.dialogs[0].tidyWorktrees, expected);
  }
});

test("a merge keeps the worktree unless tidying is on", async () => {
  for (const [value, kept] of [[true, false], [undefined, true], ["true", true]]) {
    const calls = [];
    globalThis.herdrStub.exec = async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    };
    globalThis.herdrStub.propsValue = { tidyWorktrees: value };
    let job = null;
    const cx = { notify() {}, spawn: run => { job = run(cx); } };
    new Dialog().mergeWorktree({ path: "/w/task", branch: "task", tidyWorktrees: value }, cx);
    await job;
    const graph = new GitGraph();
    graph.runWorktreeAction = (label, actionCx, run) => { job = run(actionCx); };
    graph.mergeWorktree({ path: "/w/task", branch: "task" }, cx);
    await job;
    const merges = calls.filter(call => call.includes("merge"));
    assert.equal(merges.length, 2);
    for (const call of merges) assert.equal(call.includes("--no-remove"), kept);
  }
});
