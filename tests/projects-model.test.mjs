import test from "node:test";
import assert from "node:assert/strict";
import {
  branchVisible,
  buildProjects,
  normalizeFolder,
  overrideFor,
  terminalLabel,
} from "../mods/projects/model.js";

const home = "/home/me";
const space = (id, machine, folder, extra = {}) => ({
  id,
  name: extra.name ?? id,
  named: extra.named ?? false,
  folder,
  machine,
  branch: extra.branch ?? null,
  active: extra.active ?? false,
  tabs: extra.tabs ?? [],
});

test("remote paths keep ~ literal while local paths expand home", () => {
  const projects = buildProjects({
    spaces: [
      space("a", "box", "~"),
      space("b", "box", "~/code/app"),
      space("c", null, "~"),
      space("d", null, "~/code/site"),
    ],
    panes: [],
    agents: [],
    terminals: [],
    roots: {},
    overrides: {},
    home,
  });
  const byId = Object.fromEntries(projects.map(p => [p.key, p]));
  assert.equal(byId.a.rootPath, "~");
  assert.equal(byId.a.baseName, "~");
  assert.equal(byId.a.name, "~");
  assert.equal(byId.a.displayPath, "~");
  assert.equal(byId.b.rootPath, "~/code/app");
  assert.equal(byId.b.baseName, "app");
  assert.equal(byId.b.name, "app");
  assert.equal(byId.b.displayPath, "~/code/app");
  assert.equal(byId.c.rootPath, home);
  assert.equal(byId.c.baseName, "~");
  assert.equal(byId.c.displayPath, "~");
  assert.equal(byId.d.rootPath, `${home}/code/site`);
  assert.equal(byId.d.baseName, "site");
  assert.equal(byId.d.displayPath, "~/code/site");
  assert.equal(normalizeFolder("~/x", "box", home), "~/x");
  assert.equal(normalizeFolder("~/x", null, home), `${home}/x`);
});

test("remote overrides use machine:rootPath, key then baseName; plain paths stay local", () => {
  const remote = { machine: "box", rootPath: "~/code/app", key: "space-1", baseName: "app" };
  const config = {
    "~/code/app": { name: "plain-remote" },
    "box:~/code/app": { name: "machine-root" },
    "space-1": { name: "by-key" },
    app: { name: "by-base" },
  };
  assert.deepEqual(overrideFor(remote, config, home), { name: "machine-root" });
  assert.deepEqual(overrideFor(remote, { "space-1": config["space-1"], app: config.app }, home), { name: "by-key" });
  assert.deepEqual(overrideFor(remote, { app: config.app }, home), { name: "by-base" });
  assert.equal(overrideFor(remote, { "~/code/app": config["~/code/app"] }, home), null);
  const local = { machine: null, rootPath: `${home}/code/app`, key: "space-2", baseName: "app" };
  assert.deepEqual(overrideFor(local, { [`~/code/app`]: { name: "display" }, "space-2": { name: "key" } }, home), { name: "display" });
  assert.deepEqual(overrideFor(local, { "space-2": { name: "key" }, app: { name: "base" } }, home), { name: "key" });
  assert.deepEqual(
    overrideFor(local, { [local.rootPath]: { icon: "custom.png" }, app: { name: "base", color: "red", icon: "old.png" } }, home),
    { name: "base", color: "red", icon: "custom.png" },
  );
  const projects = buildProjects({
    spaces: [space("space-1", "box", "~/code/app")],
    panes: [],
    agents: [],
    terminals: [],
    roots: { "box:~/code/app": "~/code/app" },
    overrides: { "box:~/code/app": { name: "Remote name", icon: "x.svg" } },
    home,
  });
  assert.equal(projects[0].name, "Remote name");
  assert.deepEqual(projects[0].override, { name: "Remote name", icon: "x.svg" });
});

test("buildProjects builds items and sorts masters first", () => {
  const spaces = [space("s1", null, "/work/repo", { tabs: [{ id: "t1", index: 1 }], active: true })];
  const panes = [
    { pane: "p1", terminal: "term1", tab: "t1", cwd: "/work/repo", branch: "feature", title: "zsh", program: { name: "zsh", shell: true }, focused: false },
    { pane: "p2", terminal: "term2", tab: "t1", cwd: "/work/repo/sub", branch: "main", title: "claude", program: { name: "claude", agent: true }, focused: true },
  ];
  const agents = [
    { address: "term2", pane: "p2", space: "s1", tab: "t1", status: "working", program: { name: "claude" }, title: "claude", focused: true },
  ];
  const terminals = [{ address: "term1", labels: { role: "master" } }];
  const projects = buildProjects({
    spaces,
    panes,
    agents,
    terminals,
    roots: { ":/work/repo": "/work/repo" },
    overrides: {},
    home,
  });
  assert.equal(projects.length, 1);
  const items = projects[0].items;
  assert.deepEqual(items.map(item => item.kind === "agent" ? item.agent.address : item.pane.terminal), ["term1", "term2"]);
  assert.equal(items[0].master, true);
  assert.equal(projects[0].spaceItems, undefined);
});

test("branches main and master are hidden", () => {
  assert.equal(branchVisible("main"), false);
  assert.equal(branchVisible("master"), false);
  assert.equal(branchVisible("feature/x"), true);
  assert.equal(branchVisible(null), false);
});

test("shell terminal labels are relative and never turn /tmp/x into tmp/x", () => {
  const pane = (cwd, extra = {}) => ({
    cwd,
    title: "/raw/title",
    program: { name: "zsh", shell: true },
    ...extra,
  });
  assert.equal(terminalLabel(pane("/work/repo"), "/work/repo"), "zsh");
  assert.equal(terminalLabel(pane("/work/repo/sub"), "/work/repo"), "sub");
  assert.equal(terminalLabel(pane("/tmp/x"), "/work/repo"), "../../tmp/x");
  assert.notEqual(terminalLabel(pane("/tmp/x"), "/work/repo"), "tmp/x");
  assert.notEqual(terminalLabel(pane("/tmp/x"), "/"), "tmp/x");
  assert.equal(terminalLabel(pane("/work/repo/sub", { name: "Mine" }), "/work/repo"), "Mine");
  assert.equal(terminalLabel({ cwd: "/work/repo", title: "✳ build", program: { name: "node", shell: false } }, "/work/repo"), "build");
});
