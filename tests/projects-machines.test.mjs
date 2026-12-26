import test from "node:test";
import assert from "node:assert/strict";
import { machineConnected, machineGroups, machineStateText, remoteMachineNames } from "../mods/projects/machines.js";

const project = (machine, key, name = key) => ({ machine, key, name });

test("no remote means one group and no headers", () => {
  const projects = [project(null, "a"), project(null, "b")];
  const groups = machineGroups({ layouts: [{ name: null, layout: "ready" }], core: [], projects });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].machine, null);
  assert.equal(groups[0].connected, true);
  assert.deepEqual(groups[0].projects.map(p => p.key), ["a", "b"]);
  assert.deepEqual(remoteMachineNames({ core: [], projects }), []);
  assert.equal(groups.some(g => g.machine), false);
});

test("remote machines are grouped local first then by name and skip temporary", () => {
  const core = [
    { name: "zeta", state: "connected" },
    { name: "alpha", state: "unreachable", why: "no route" },
    { name: "tmp", state: "connected", temporary: true },
  ];
  const layouts = [{ name: null, layout: "ready" }, { name: "alpha", layout: "unavailable" }, { name: "zeta", layout: "ready" }];
  const projects = [project("zeta", "z"), project(null, "l"), project("alpha", "a"), project("space-only", "s")];
  const groups = machineGroups({ layouts, core, projects });
  assert.deepEqual(groups.map(g => g.machine), [null, "alpha", "space-only", "zeta"]);
  assert.deepEqual(groups[0].projects.map(p => p.key), ["l"]);
  assert.equal(groups[1].connected, false);
  assert.equal(groups[1].stateText, "offline");
  assert.equal(groups[1].why, "no route");
  assert.equal(groups[2].stateText, "connecting");
  assert.equal(groups[3].connected, true);
  assert.equal(groups[3].stateText, null);
  assert.deepEqual(remoteMachineNames({ core, projects }), ["alpha", "space-only", "zeta"]);
});

test("machine states map to header text", () => {
  assert.equal(machineStateText("unreachable", "unavailable"), "offline");
  assert.equal(machineStateText("needs_login", "ready"), "needs login");
  assert.equal(machineStateText("connecting", "loading"), "connecting");
  assert.equal(machineStateText(null, "loading"), "connecting");
  assert.equal(machineStateText("sleeping_now", "ready"), "sleeping now");
  assert.equal(machineStateText("connected", "ready"), null);
  assert.equal(machineStateText("connected", "unavailable"), "offline");
  assert.equal(machineConnected("connected"), true);
  assert.equal(machineConnected("needs_login"), false);
  assert.equal(machineConnected(null), true);
  assert.equal(machineConnected(null, "ready"), true);
  assert.equal(machineConnected(null, "loading"), false);
  assert.equal(machineConnected("connected", "unavailable"), false);
});

test("no core state yet follows the layout and a connected core with unavailable layout is offline", () => {
  const ready = machineGroups({
    layouts: [{ name: "box", layout: "ready" }],
    core: [],
    projects: [project("box", "a")],
  });
  assert.equal(ready[1].connected, true);
  assert.equal(ready[1].stateText, null);
  const loading = machineGroups({
    layouts: [{ name: "box", layout: "loading" }],
    core: [],
    projects: [project("box", "a")],
  });
  assert.equal(loading[1].connected, false);
  assert.equal(loading[1].stateText, "connecting");
  const unavailable = machineGroups({
    layouts: [{ name: "box", layout: "unavailable" }],
    core: [{ name: "box", state: "connected" }],
    projects: [project("box", "a")],
  });
  assert.equal(unavailable[1].connected, false);
  assert.equal(unavailable[1].stateText, "offline");
});

test("empty remote group is kept and connected local can create a space", () => {
  const groups = machineGroups({
    layouts: [{ name: "box", layout: "ready" }],
    core: [{ name: "box", state: "connected" }],
    projects: [],
  });
  assert.deepEqual(groups.map(g => [g.machine, g.projects.length, g.connected]), [[null, 0, true], ["box", 0, true]]);
});
