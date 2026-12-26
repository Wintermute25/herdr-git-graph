import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./helpers/herdr.mjs";
import { hash } from "../mods/projects/paths.js";

const { default: Projects } = await import("../mods/projects/main.js");

function createClock() {
  let now = 0;
  const timers = [];
  return {
    now: () => now,
    after(ms, fn) {
      const timer = { at: now + ms, fn, cancel() { timer.cancelled = true; } };
      timers.push(timer);
      return timer;
    },
    intervals: [],
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = timers.filter(t => !t.cancelled && t.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        timers.splice(timers.indexOf(due), 1);
        due.fn();
      }
      now = target;
    },
  };
}

const STALE_CX = "cx is no longer valid: it was captured during an earlier call and used later. Use cx.spawn or take cx from the callback arguments";

function createCx(clock) {
  const jobs = new Set();
  const state = { notifyCount: 0, clipboard: [] };
  const assertValid = scope => {
    if (!scope.valid) throw new Error(STALE_CX);
  };
  const makeCtx = scope => ({
    notify() { assertValid(scope); state.notifyCount++; },
    stop_propagation() { assertValid(scope); },
    write_to_clipboard(text) { assertValid(scope); state.clipboard.push(text); },
    focus_handle() { assertValid(scope); return { focus() {} }; },
    spawn(fn) {
      assertValid(scope);
      const spawnScope = { valid: true };
      const spawnCx = makeCtx(spawnScope);
      const p = Promise.resolve().then(async () => {
        try {
          return await fn(spawnCx);
        } finally {
          spawnScope.valid = false;
        }
      });
      jobs.add(p);
      p.then(() => jobs.delete(p), () => jobs.delete(p));
      p.catch(() => {});
      return p;
    },
    timer: {
      after(ms, fn) {
        assertValid(scope);
        return clock.after(ms, () => {
          const timerScope = { valid: true };
          const timerCx = makeCtx(timerScope);
          try {
            fn(timerCx);
          } finally {
            timerScope.valid = false;
          }
        });
      },
      every(ms, fn) {
        assertValid(scope);
        const timer = { fn, ms, cancel() { timer.cancelled = true; } };
        clock.intervals.push(timer);
        return timer;
      },
    },
  });
  async function flush() {
    for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve));
  }
  return {
    call(fn) {
      const scope = { valid: true };
      const cx = makeCtx(scope);
      try {
        return fn(cx);
      } finally {
        scope.valid = false;
      }
    },
    flush,
    get notifyCount() { return state.notifyCount; },
    set notifyCount(value) { state.notifyCount = value; },
    clipboard: state.clipboard,
  };
}

function nodes(el, out = []) {
  if (!el || typeof el !== "object" || !el.tag) return out;
  out.push(el);
  for (const kid of el.kids ?? []) nodes(kid, out);
  return out;
}

function byId(root, id) {
  return nodes(root).find(el => el.idVal === id) ?? null;
}

function textOf(el) {
  if (typeof el === "string" || typeof el === "number") return String(el);
  if (!el || typeof el !== "object") return "";
  return (el.kids ?? []).map(textOf).join("");
}

function callNames(el) {
  return (el?.calls ?? []).map(call => Array.isArray(call) ? call[0] : call);
}

function hasCall(el, name) {
  return callNames(el).includes(name);
}

const space = (id, machine, folder, extra = {}) => ({
  id,
  name: extra.name ?? id,
  named: true,
  folder,
  machine,
  branch: extra.branch ?? null,
  active: extra.active ?? false,
  tabs: [{ id: `${id}-tab`, index: 1 }],
});

const agent = (address, spaceId, status, extra = {}) => ({
  address,
  pane: extra.pane ?? `${address}-pane`,
  space: spaceId,
  tab: extra.tab ?? `${spaceId}-tab`,
  tab_index: 1,
  status,
  since: extra.since ?? null,
  program: { name: "claude", key: "claude", icon: null, tint: true, shell: false, agent: true },
  title: extra.title ?? "claude",
  pane_name: null,
  focused: extra.focused ?? false,
});

const pane = (id, spaceId, extra = {}) => ({
  pane: `${id}-pane`,
  terminal: id,
  tab: extra.tab ?? `${spaceId}-tab`,
  cwd: extra.cwd ?? "/home/test/work",
  branch: extra.branch ?? null,
  title: extra.title ?? "claude",
  name: null,
  program: { name: "claude", key: "claude", icon: null, tint: true, shell: false, agent: true },
  focused: extra.focused ?? false,
  status: null,
});

function setup(options = {}) {
  globalThis.herdrStub.reset();
  const clock = options.clock ?? createClock();
  const cx = createCx(clock);
  const runCalls = [];
  globalThis.herdrStub.run = (...args) => { runCalls.push(args); return null; };
  globalThis.herdrStub.spaces = () => options.spaces ?? [];
  globalThis.herdrStub.panes = () => options.panes ?? [];
  globalThis.herdrStub.agents = () => options.agents ?? [];
  globalThis.herdrStub.terminals = () => options.terminals ?? [];
  globalThis.herdrStub.machines = () => options.machines ?? [];
  globalThis.herdrStub.layout = () => options.layout ?? null;
  if (options.masterSkill) globalThis.herdrStub.readTextFile = async path => path.endsWith("herdr-master/SKILL.md") ? "skill" : null;
  globalThis.herdrStub.hc = options.hc ?? (async () => ({ code: 0, stdout: "{}", stderr: "" }));
  for (const [key, value] of Object.entries(options.storage ?? {})) localStorage.setItem(key, value);
  if (options.now !== undefined) {
    const realNow = Date.now;
    Date.now = () => options.now;
    const restore = () => { Date.now = realNow; };
    return { clock, cx, runCalls, restore };
  }
  return { clock, cx, runCalls, restore: () => {} };
}

async function renderView(options = {}) {
  const env = setup(options);
  const view = new Projects();
  env.cx.call(cx => view.init({}, cx));
  await env.cx.flush();
  const tree = env.cx.call(cx => view.render(cx));
  await env.cx.flush();
  return { ...env, view, tree };
}

test("the test cx behaves like the host and isolates lifetimes", async () => {
  const clock = createClock();
  const cx = createCx(clock);
  let initCx = null;
  cx.call(c => { initCx = c; c.notify(); });
  assert.throws(() => initCx.notify(), /cx is no longer valid/);
  let eventCx = null;
  cx.call(c => { eventCx = c; c.stop_propagation(); c.write_to_clipboard("x"); });
  assert.deepEqual(cx.clipboard, ["x"]);
  assert.throws(() => eventCx.write_to_clipboard("y"), /cx is no longer valid/);
  let spawnCx = null;
  let validAfterAwait = false;
  const job = cx.call(c => c.spawn(async taskCx => {
    spawnCx = taskCx;
    await Promise.resolve();
    taskCx.notify();
    validAfterAwait = true;
  }));
  await job;
  assert.equal(validAfterAwait, true);
  assert.throws(() => spawnCx.notify(), /cx is no longer valid/);
  let timerCx = null;
  cx.call(c => c.timer.after(10, timer => {
    timerCx = timer;
    timer.notify();
  }));
  clock.advance(10);
  assert.throws(() => timerCx.notify(), /cx is no longer valid/);
});

test("hover dwell applies hover after 70ms, clears once and quick crossings stay silent", async () => {
  const now = 1000000;
  const agentA = agent("a1", "s1", "working", { since: now - 10000 });
  const agentB = agent("a2", "s1", "working", { since: now - 10000 });
  const panes = [pane("a1", "s1"), pane("a2", "s1")];
  const env = await renderView({
    now,
    masterSkill: true,
    spaces: [space("s1", null, "/home/test/work")],
    panes,
    agents: [agentA, agentB],
  });
  try {
    const { view, cx, clock } = env;
    const tree = cx.call(c => view.render(c));
    const rowA = byId(tree, `project-item-${hash("a1")}`);
    const rowB = byId(tree, `project-item-${hash("a2")}`);
    assert.ok(rowA?.onHover);
    assert.ok(rowB?.onHover);
    globalThis.herdrStub.sharedCalls = [];
    const before = cx.notifyCount;
    cx.call(c => rowA.onHover(true, c));
    clock.advance(30);
    cx.call(c => rowA.onHover(false, c));
    assert.equal(globalThis.herdrStub.sharedCalls.length, 0);
    assert.equal(cx.notifyCount, before);
    cx.call(c => rowA.onHover(true, c));
    clock.advance(30);
    cx.call(c => rowA.onHover(false, c));
    cx.call(c => rowB.onHover(true, c));
    clock.advance(30);
    cx.call(c => rowB.onHover(false, c));
    clock.advance(100);
    assert.equal(globalThis.herdrStub.sharedCalls.length, 0);
    assert.equal(cx.notifyCount, before);
    cx.call(c => rowA.onHover(true, c));
    clock.advance(70);
    assert.deepEqual(globalThis.herdrStub.sharedCalls, [["agents.hover", "a1"]]);
    assert.equal(cx.notifyCount, before + 1);
    const hovered = cx.call(c => view.render(c));
    const hoveredRow = byId(hovered, `project-item-${hash("a1")}`);
    assert.match(textOf(hoveredRow), /☆/);
    cx.call(c => rowA.onHover(false, c));
    assert.deepEqual(globalThis.herdrStub.sharedCalls, [["agents.hover", "a1"], ["agents.hover", null]]);
    assert.equal(cx.notifyCount, before + 2);
  } finally {
    env.restore();
  }
});

test("the 30s tick notifies only when a shown duration label changes", async () => {
  let now = 1000000;
  const realNow = Date.now;
  Date.now = () => now;
  const a = agent("a1", "s1", "working", { since: now - 10000 });
  const env = setup({
    now,
    spaces: [space("s1", null, "/home/test/work")],
    panes: [pane("a1", "s1")],
    agents: [a],
  });
  try {
    const view = new Projects();
    env.cx.call(cx => view.init({}, cx));
    await env.cx.flush();
    env.cx.call(cx => view.render(cx));
    env.cx.notifyCount = 0;
    now += 10000;
    Date.now = () => now;
    env.cx.call(cx => view.tick(cx));
    assert.equal(env.cx.notifyCount, 0);
    now += 50000;
    Date.now = () => now;
    env.cx.call(cx => view.tick(cx));
    assert.equal(env.cx.notifyCount, 1);
    now += 10000;
    Date.now = () => now;
    env.cx.call(cx => view.tick(cx));
    assert.equal(env.cx.notifyCount, 1);
  } finally {
    Date.now = realNow;
  }
});

test("local only render has no machine headers, hides main branches and folds smoothly", async () => {
  const now = 1000000;
  const a = agent("a1", "s1", "working", { since: now - 10000 });
  const p = pane("t1", "s1", { branch: "feature", cwd: "/home/test/work/repo" });
  const env = await renderView({
    now,
    spaces: [space("s1", null, "/home/test/work/repo", { active: true })],
    panes: [pane("a1", "s1", { branch: "main", cwd: "/home/test/work/repo" }), p],
    agents: [a],
    terminals: [{ address: "t1", labels: { role: "master" } }],
  });
  try {
    const { view, cx, clock } = env;
    const tree = cx.call(c => view.render(c));
    assert.equal(byId(tree, "machine-local"), null);
    assert.ok(byId(tree, "projects-new"));
    const all = nodes(tree);
    const rows = all.filter(el => el.tag === "h_flex" && el.idVal?.startsWith("project-item-"));
    assert.equal(rows.length, 2);
    assert.equal(byId(tree, `project-item-${hash("a1")}`).height, 30);
    assert.equal(byId(tree, `project-item-${hash("t1")}`).height, 38);
    const wrapper = all.find(el => el.idVal?.startsWith("project-children-"));
    assert.ok(wrapper);
    assert.equal(wrapper.overflowHidden, true);
    assert.equal(wrapper.height, 70);
    assert.deepEqual(wrapper.transitions[0], { prop: "height", policy: { duration: 140, easing: "ease-out" } });
    const projectRow = byId(tree, "project-0");
    assert.match(projectRow.tooltipText, /s1/);
    assert.match(projectRow.tooltipText, /This computer/);
    assert.match(projectRow.tooltipText, /~\/work\/repo/);
    assert.equal(textOf(projectRow).includes("This computer"), false);
    const fold = byId(tree, "project-fold-0");
    cx.call(c => fold.onClick({}, c));
    assert.equal(JSON.parse(localStorage.getItem("projects.folded")).includes("s1"), true);
    const foldedTree = cx.call(c => view.render(c));
    const foldedWrapper = nodes(foldedTree).find(el => el.idVal?.startsWith("project-children-"));
    assert.equal(foldedWrapper.height, 0);
    assert.equal(nodes(foldedWrapper).some(el => el.tag === "h_flex" && el.idVal?.startsWith("project-item-")), true);
    clock.advance(160);
    const settledTree = cx.call(c => view.render(c));
    const settledWrapper = nodes(settledTree).find(el => el.idVal?.startsWith("project-children-"));
    assert.equal(settledWrapper.height, 0);
    assert.equal(nodes(settledWrapper).some(el => el.tag === "h_flex" && el.idVal?.startsWith("project-item-")), false);
  } finally {
    env.restore();
  }
});

test("unfolding during the closing transition keeps the tree open", async () => {
  const now = 1000000;
  const a = agent("a1", "s1", "working", { since: now - 10000 });
  const env = await renderView({
    now,
    spaces: [space("s1", null, "/home/test/work/repo", { active: true })],
    panes: [pane("a1", "s1", { branch: "feature", cwd: "/home/test/work/repo" })],
    agents: [a],
  });
  try {
    const { view, cx, clock } = env;
    const tree = cx.call(c => view.render(c));
    cx.call(c => byId(tree, "project-fold-0").onClick({}, c));
    const foldedTree = cx.call(c => view.render(c));
    cx.call(c => byId(foldedTree, "project-fold-0").onClick({}, c));
    const reopened = cx.call(c => view.render(c));
    const wrapper = nodes(reopened).find(el => el.idVal?.startsWith("project-children-"));
    assert.equal(wrapper.height, 38);
    assert.equal(nodes(wrapper).some(el => el.tag === "h_flex" && el.idVal?.startsWith("project-item-")), true);
    clock.advance(200);
    const settled = cx.call(c => view.render(c));
    assert.equal(nodes(settled).find(el => el.idVal?.startsWith("project-children-")).height, 38);
  } finally {
    env.restore();
  }
});

test("a logo resolved after render triggers a notify", async () => {
  const env = setup({ now: 1000000 });
  globalThis.herdrStub.spaces = () => [space("s1", null, "/home/test/work/repo")];
  try {
    const { cx, clock } = env;
    const view = new Projects();
    cx.call(c => view.init({}, c));
    await cx.flush();
    let calls = 0;
    view.lookups.detectLogo = async () => {
      calls++;
      return "data/projects-logos/late.svg";
    };
    cx.notifyCount = 0;
    cx.call(c => view.render(c));
    assert.equal(calls, 0);
    await cx.flush();
    assert.equal(calls, 1);
    assert.equal(cx.notifyCount, 0);
    clock.advance(50);
    await cx.flush();
    assert.equal(cx.notifyCount, 1);
    const tree = cx.call(c => view.render(c));
    assert.equal(nodes(tree).some(el => el.tag === "svg" && el.args[0] === "data/projects-logos/late.svg"), true);
  } finally {
    env.restore();
  }
});

test("posted work isolates exceptions and cancelling an after before creation works", async () => {
  const env = await renderView({ now: 1000000 });
  try {
    const { view, cx, clock } = env;
    cx.notifyCount = 0;
    view.post(() => { throw new Error("boom"); });
    view.post(postCx => postCx.notify());
    await cx.flush();
    assert.equal(cx.notifyCount, 1);
    let fired = 0;
    const task = view.after(50, () => { fired++; });
    task.cancel();
    await cx.flush();
    clock.advance(100);
    await cx.flush();
    assert.equal(fired, 0);
    let firedLater = 0;
    view.after(50, timerCx => { firedLater++; timerCx.notify(); });
    await cx.flush();
    clock.advance(50);
    assert.equal(firedLater, 1);
  } finally {
    env.restore();
  }
});

test("mixed machines group under headers with icons, plus buttons and no top plus", async () => {
  const now = 1000000;
  const a = agent("a1", "s1", "working", { since: now - 10000 });
  const env = await renderView({
    now,
    spaces: [
      space("s1", null, "/home/test/work/local"),
      space("s2", "box", "~/code/app", { name: "app" }),
    ],
    panes: [pane("a1", "s1", { branch: "feature" })],
    agents: [a],
    machines: [{ name: "box", layout: "ready" }],
    hc: async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "box", state: "connected" }] }), stderr: "" }),
  });
  try {
    const { view, cx, runCalls } = env;
    const tree = cx.call(c => view.render(c));
    assert.equal(byId(tree, "projects-new"), null);
    const localHead = byId(tree, "machine-local");
    const remoteHead = byId(tree, "machine-box");
    assert.ok(localHead);
    assert.ok(remoteHead);
    assert.equal(nodes(localHead).some(el => el.tag === "svg" && el.args[0].endsWith("monitor.svg")), true);
    assert.equal(nodes(remoteHead).some(el => el.tag === "svg" && el.args[0].endsWith("server.svg")), true);
    assert.match(textOf(localHead), /This computer/);
    assert.match(textOf(remoteHead), /box/);
    assert.equal(textOf(remoteHead).includes("connected"), false);
    const plus = byId(tree, "machine-add-box");
    assert.ok(plus);
    assert.equal(plus.tooltipText, "New space on box");
    assert.equal(plus.sizeValue, 18);
    assert.equal(nodes(plus).some(el => el.tag === "svg" && el.args[0].endsWith("plus.svg") && el.args.length > 0), true);
    cx.call(c => plus.onClick({}, c));
    assert.deepEqual(runCalls.at(-1), ["space.new", { machine: "box" }]);
    const remoteRow = nodes(tree).find(el => el.tag === "h_flex" && el.idVal?.startsWith("project-") && el.tooltipText?.includes("~/code/app"));
    assert.ok(remoteRow);
    assert.match(remoteRow.tooltipText, /app/);
    assert.match(remoteRow.tooltipText, /box/);
    assert.equal(textOf(remoteRow).includes("box"), false);
  } finally {
    env.restore();
  }
});

test("offline machines draw faded with idle marks, no duration, needs you, star or plus", async () => {
  const now = 1000000;
  const a = agent("a1", "s2", "blocked", { since: now - 61000 });
  const a2 = agent("a2", "s2", "working", { since: now - 61000 });
  const env = await renderView({
    now,
    spaces: [space("s2", "box", "/srv/app")],
    panes: [pane("a1", "s2", { branch: "feature" }), pane("a2", "s2", { branch: "feature" })],
    agents: [a, a2],
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "box", state: "unreachable", why: "no route" }] }),
      stderr: "",
    }),
  });
  try {
    const { view, cx } = env;
    const tree = cx.call(c => view.render(c));
    assert.match(textOf(byId(tree, "machine-box")), /offline/);
    assert.equal(byId(tree, "machine-box").tooltipText, "no route");
    assert.equal(byId(tree, "machine-add-box"), null);
    assert.equal(byId(tree, "machine-new-box"), null);
    assert.equal(nodes(tree).some(el => el.opacityValue === 0.5), true);
    assert.equal(textOf(tree).includes("Needs you"), false);
    assert.equal(textOf(tree).includes("★"), false);
    assert.equal(textOf(tree).includes("☆"), false);
    assert.equal(textOf(tree).includes("1m"), false);
    const row = byId(tree, `project-item-${hash("a2")}`);
    const marks = nodes(row).filter(el => el.tag === "svg").map(el => el.args[0]);
    assert.equal(marks.some(path => path.endsWith("mark-idle.svg")), true);
    assert.equal(marks.some(path => path.endsWith("ring.svg")), false);
    assert.equal(hasCall(row, "spin"), false);
    assert.equal(hasCall(row, "loop"), false);
  } finally {
    env.restore();
  }
});

test("a remote before the first machine listing follows the ready layout", async () => {
  const now = 1000000;
  const a = agent("a1", "s2", "working", { since: now - 10000 });
  const env = await renderView({
    now,
    spaces: [space("s2", "box", "/srv/app")],
    panes: [pane("a1", "s2", { branch: "feature" })],
    agents: [a],
    machines: [{ name: "box", layout: "ready" }],
    hc: async () => ({ code: 0, stdout: "{}", stderr: "" }),
  });
  try {
    const tree = env.cx.call(c => env.view.render(c));
    const head = byId(tree, "machine-box");
    assert.match(textOf(head), /box/);
    assert.equal(textOf(head).includes("connecting"), false);
    assert.equal(nodes(tree).some(el => el.opacityValue === 0.5), false);
    assert.equal(byId(tree, "machine-add-box") !== null, true);
  } finally {
    env.restore();
  }
});

test("needs login shows guidance with a working Copy button", async () => {
  const env = await renderView({
    now: 1000000,
    spaces: [space("s2", "box", "/srv/app")],
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "box", state: "needs_login" }] }),
      stderr: "",
    }),
  });
  try {
    const { view, cx } = env;
    let tree = cx.call(c => view.render(c));
    assert.match(textOf(byId(tree, "machine-box")), /needs login/);
    assert.equal(textOf(tree).includes("hc machine login box"), true);
    const copy = byId(tree, "machine-login-copy-box");
    assert.ok(copy);
    assert.match(textOf(copy), /Copy/);
    cx.call(c => copy.onClick({}, c));
    assert.deepEqual(cx.clipboard, ["hc machine login box"]);
    tree = cx.call(c => view.render(c));
    assert.match(textOf(byId(tree, "machine-login-copy-box")), /Copied/);
    assert.equal(byId(tree, "machine-add-box"), null);
  } finally {
    env.restore();
  }
});

test("a connected machine with no spaces offers New space and an offline one does not", async () => {
  const connected = await renderView({
    machines: [{ name: "box", layout: "ready" }],
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "box", state: "connected" }, { name: "off", state: "unreachable" }] }),
      stderr: "",
    }),
  });
  try {
    const { view, cx } = connected;
    const tree = cx.call(c => view.render(c));
    const row = byId(tree, "machine-new-box");
    assert.ok(row);
    assert.match(textOf(row), /New space/);
    cx.call(c => row.onClick({}, c));
    assert.deepEqual(connected.runCalls.at(-1), ["space.new", { machine: "box" }]);
    assert.equal(byId(tree, "machine-new-off"), null);
  } finally {
    connected.restore();
  }
  const offline = await renderView({
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "off", state: "unreachable" }] }),
      stderr: "",
    }),
  });
  try {
    const tree = offline.cx.call(c => offline.view.render(c));
    assert.equal(byId(tree, "machine-new-off"), null);
  } finally {
    offline.restore();
  }
});

test("rail groups with separators and tooltips, keeping offline tiles faded", async () => {
  const layout = { id: "root", children: [{ id: "sidebar", size: { px: 120 }, children: [] }] };
  const env = await renderView({
    layout,
    spaces: [
      space("s1", null, "/home/test/work/local", { name: "local" }),
      space("s2", "box", "/srv/app", { name: "app" }),
    ],
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "box", state: "unreachable" }] }),
      stderr: "",
    }),
  });
  try {
    const tree = env.cx.call(c => env.view.render(c));
    assert.equal(byId(tree, "projects-new-rail"), null);
    const sep = byId(tree, "project-rail-separator-box");
    assert.ok(sep);
    assert.equal(nodes(sep).some(el => el.tag === "svg" && el.args[0].endsWith("server.svg")), true);
    const remoteTile = byId(tree, `project-rail-${hash("s2")}`);
    assert.ok(remoteTile);
    assert.match(remoteTile.tooltipText, /app/);
    assert.match(remoteTile.tooltipText, /box/);
    assert.equal(remoteTile.opacityValue, 0.5);
    const localTile = byId(tree, `project-rail-${hash("s1")}`);
    assert.match(localTile.tooltipText, /local/);
    assert.match(localTile.tooltipText, /This computer/);
  } finally {
    env.restore();
  }
});

test("render starts no exec synchronously", async () => {
  let execs = 0;
  const env = setup({
    now: 1000000,
    spaces: [space("s1", null, "/home/test/work")],
  });
  try {
    const view = new Projects();
    env.cx.call(cx => view.init({}, cx));
    await env.cx.flush();
    globalThis.herdrStub.exec = async () => {
      execs++;
      return { code: 0, stdout: "", stderr: "" };
    };
    env.cx.call(cx => view.render(cx));
    assert.equal(execs, 0);
  } finally {
    env.restore();
  }
});

async function waitFor(predicate, timeout = 3000) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > timeout) throw new Error("timed out waiting for condition");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function useFileConfig(appHome, configPath) {
  globalThis.herdrStub.appHome = () => appHome;
  globalThis.herdrStub.readTextFile = async path => existsSync(path) ? readFileSync(path, "utf8") : null;
  globalThis.herdrStub.writeTextFile = async (path, text, expected) => {
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (current !== expected) throw new Error("stale write");
    writeFileSync(path, text);
    return null;
  };
}

test("right-click on project rows and rail tiles opens the project icon menu", async () => {
  const env = await renderView({
    now: 1000000,
    spaces: [space("s1", null, "/home/me/repo")],
    panes: [pane("a1", "s1", { cwd: "/home/me/repo" })],
  });
  try {
    const { view, cx } = env;
    const tree = cx.call(c => view.render(c));
    const row = byId(tree, "project-0");
    assert.equal(typeof row.mouseDown.right, "function");
    cx.call(c => row.mouseDown.right({}, c));
    assert.equal(globalThis.herdrStub.overlays.length, 1);
    const overlay = globalThis.herdrStub.overlays[0];
    assert.equal(overlay.mod, "projects");
    assert.equal(overlay.kind, "popup");
    assert.equal(overlay.props.menu, "project");
    assert.equal(overlay.props.rootPath, "/home/me/repo");
    assert.equal(overlay.props.machine, null);
    globalThis.herdrStub.layout = () => ({ id: "root", children: [{ id: "sidebar", size: { px: 120 }, children: [] }] });
    const railTree = cx.call(c => view.render(c));
    const tile = byId(railTree, `project-rail-${hash("s1")}`);
    assert.equal(typeof tile.mouseDown.right, "function");
    cx.call(c => tile.mouseDown.right({}, c));
    assert.equal(globalThis.herdrStub.overlays.length, 2);
    assert.equal(globalThis.herdrStub.overlays[1].props.rootPath, "/home/me/repo");
  } finally {
    env.restore();
  }
});

async function pickThroughMenu(env, item, hasIcon = false) {
  globalThis.herdrStub.propsValue = {};
  const view = new Projects();
  env.cx.call(cx => view.init({}, cx));
  await env.cx.flush();
  env.cx.call(cx => view.render(cx));
  const other = new Projects();
  env.cx.call(cx => other.init({}, cx));
  view.openProjectMenu({ rootPath: "/home/me/repo", machine: null, override: hasIcon ? { icon: "x" } : null });
  globalThis.herdrStub.propsValue = { ...globalThis.herdrStub.overlays.at(-1).props, overlay: "ov9" };
  const menu = new Projects();
  env.cx.call(cx => menu.init({}, cx));
  const tree = env.cx.call(cx => menu.render(cx));
  env.cx.call(cx => byId(tree, `project-menu-item-${item}`).onClick({}, cx));
  assert.equal(globalThis.herdrStub.closed.at(-1), "ov9");
  globalThis.herdrStub.propsValue = {};
  for (const copy of [view, other, view]) env.cx.call(cx => copy.render(cx));
  await env.cx.flush();
}

const configBumps = () => globalThis.herdrStub.sharedCalls.filter(([key]) => key === "projects.config");

test("the icon menu navigates with keys and cancel changes nothing", async () => {
  const env = setup({ now: 1000000 });
  try {
    let pickOptions = null;
    globalThis.herdrStub.pickFiles = async options => {
      pickOptions = options;
      return null;
    };
    globalThis.herdrStub.propsValue = {
      menu: "project",
      rootPath: "/home/me/repo",
      machine: null,
      hasIcon: true,
      overlay: "ov1",
    };
    const menu = new Projects();
    env.cx.call(cx => menu.init({}, cx));
    await env.cx.flush();
    const tree = env.cx.call(cx => menu.render(cx));
    const root = byId(tree, "project-menu");
    assert.ok(root);
    assert.match(textOf(tree), /Choose icon…/);
    assert.match(textOf(tree), /Use automatic icon/);
    env.cx.call(cx => root.onKeyDown({ key: "down" }, cx));
    env.cx.call(cx => root.onKeyDown({ key: "up" }, cx));
    env.cx.call(cx => root.onKeyDown({ key: "enter" }, cx));
    await env.cx.flush();
    assert.equal(globalThis.herdrStub.closed.at(-1), "ov1");
    assert.equal(pickOptions, null);
    assert.equal(globalThis.herdrStub.sharedCalls.at(-1)[1].action, "choose");
    await pickThroughMenu(env, 0);
    await waitFor(() => pickOptions);
    assert.deepEqual(pickOptions, { prompt: "Use as icon" });
    assert.equal(globalThis.herdrStub.notices.length, 0);
    assert.equal(configBumps().length, 0);

    globalThis.herdrStub.propsValue = {
      menu: "project",
      rootPath: "/home/me/repo",
      machine: null,
      hasIcon: false,
      overlay: "ov2",
    };
    const automatic = new Projects();
    env.cx.call(cx => automatic.init({}, cx));
    await env.cx.flush();
    const automaticTree = env.cx.call(cx => automatic.render(cx));
    assert.match(textOf(automaticTree), /Choose icon…/);
    assert.equal(textOf(automaticTree).includes("Use automatic icon"), false);
    env.cx.call(cx => byId(automaticTree, "project-menu").onKeyDown({ key: "escape" }, cx));
    assert.equal(globalThis.herdrStub.closed.at(-1), "ov2");
  } finally {
    env.restore();
  }
});

test("the icon menu saves, closes the popup and broadcasts the config change", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-menu-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const configPath = join(appHome, "projects.json");
  writeFileSync(configPath, JSON.stringify({ keep: { name: "Keep" } }, null, 2));
  const sourcePath = join(root, "picture.png");
  writeFileSync(sourcePath, "pngbytes");
  const env = setup({ now: 1000000 });
  try {
    useFileConfig(appHome, configPath);
    let pickOptions = null;
    let picks = 0;
    globalThis.herdrStub.pickFiles = async options => {
      pickOptions = options;
      picks++;
      return [sourcePath];
    };
    await pickThroughMenu(env, 0);
    await waitFor(() => configBumps().length === 1);
    assert.equal(picks, 1);
    assert.deepEqual(pickOptions, { prompt: "Use as icon" });
    const saved = JSON.parse(readFileSync(configPath, "utf8"));
    assert.deepEqual(saved.keep, { name: "Keep" });
    assert.match(saved["/home/me/repo"].icon, /^data\/projects-logos\/custom-/);
    assert.equal(existsSync(join(appHome, saved["/home/me/repo"].icon)), true);
    assert.deepEqual(configBumps(), [["projects.config", 1]]);
    assert.equal(globalThis.herdrStub.notices.length, 0);
  } finally {
    env.restore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the icon menu notifies for wrong type, too large and invalid JSON without changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-menu-bad-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const configPath = join(appHome, "projects.json");
  const wrongPath = join(root, "picture.bmp");
  writeFileSync(wrongPath, "bmp");
  const hugePath = join(root, "huge.png");
  writeFileSync(hugePath, Buffer.alloc(5 * 1024 * 1024 + 1));
  const pngPath = join(root, "picture.png");
  writeFileSync(pngPath, "png");
  const run = async (sourcePath, configText) => {
    const env = setup({ now: 1000000 });
    try {
      writeFileSync(configPath, configText);
      useFileConfig(appHome, configPath);
      globalThis.herdrStub.pickFiles = async () => [sourcePath];
      await pickThroughMenu(env, 0);
      await waitFor(() => globalThis.herdrStub.notices.length === 1);
      return {
        config: readFileSync(configPath, "utf8"),
        notice: globalThis.herdrStub.notices[0],
        shared: configBumps().length,
        custom: existsSync(join(appHome, "data", "projects-logos")),
      };
    } finally {
      env.restore();
    }
  };
  try {
    const wrong = await run(wrongPath, '{"keep":{"name":"Keep"}}');
    assert.equal(wrong.config, '{"keep":{"name":"Keep"}}');
    assert.equal(wrong.shared, 0);
    assert.equal(wrong.custom, false);
    assert.equal(typeof wrong.notice.title, "string");
    const huge = await run(hugePath, '{"keep":{"name":"Keep"}}');
    assert.equal(huge.config, '{"keep":{"name":"Keep"}}');
    assert.equal(huge.shared, 0);
    assert.equal(huge.custom, false);
    const broken = "{ not json";
    const invalid = await run(pngPath, broken);
    assert.equal(invalid.config, broken);
    assert.equal(invalid.shared, 0);
    assert.equal(invalid.custom, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the sidebar reloads projects.json when the shared config counter changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-refresh-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const configPath = join(appHome, "projects.json");
  writeFileSync(configPath, "{}");
  const env = setup({
    now: 1000000,
    spaces: [space("s1", null, "/home/me/repo")],
    panes: [pane("a1", "s1", { cwd: "/home/me/repo" })],
  });
  try {
    const { cx } = env;
    const view = new Projects();
    useFileConfig(appHome, configPath);
    cx.call(c => view.init({}, c));
    await cx.flush();
    let tree = cx.call(c => view.render(c));
    assert.equal(nodes(tree).some(el => el.tag === "image" && String(el.args[0]).includes("custom-")), false);
    writeFileSync(configPath, JSON.stringify({
      "/home/me/repo": { icon: "data/projects-logos/custom-1-2.png" },
    }));
    globalThis.herdrStub.setShared("projects.config", 1);
    tree = cx.call(c => view.render(c));
    await cx.flush();
    tree = cx.call(c => view.render(c));
    assert.equal(nodes(tree).some(el => el.tag === "image" && String(el.args[0]).includes("custom-1-2.png")), true);
  } finally {
    env.restore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("agentstate.js and agentview.js are identical in both mods", () => {
  for (const file of ["agentstate.js", "agentview.js"]) {
    const read = mod => readFileSync(new URL(`../mods/${mod}/${file}`, import.meta.url), "utf8");
    assert.equal(read("projects"), read("git-graph"), file);
  }
});

test("the project plus opens the tab in the shown pane's folder, on its machine", async () => {
  const env = await renderView({
    now: 1000000,
    spaces: [space("s1", "box", "/srv/repo")],
    panes: [pane("a1", "s1", { cwd: "/srv/repo/api" })],
    machines: [{ name: "box", layout: "ready" }],
  });
  try {
    const runs = [];
    globalThis.herdrStub.run = (name, args) => runs.push([name, args]);
    env.cx.call(c => env.view.render(c));
    env.view.hoveredRow = "project:s1";
    const tree = env.cx.call(c => env.view.render(c));
    env.cx.call(c => byId(tree, "project-add-0").onClick({}, c));
    assert.deepEqual(runs, [["tab.new", { space: "s1", folder: "/srv/repo/api" }]]);
  } finally {
    env.restore();
  }
});

function sharedReadResult(config = {}) {
  const b64 = Buffer.from(JSON.stringify(config), "utf8").toString("base64");
  return { code: 0, stdout: `/srv/home\n/srv/home/.config/herdr-app\n${b64}\n`, stderr: "" };
}

function isSharedRead(command, args, options) {
  return options?.on === "box" && command === "sh" && args.length === 3 && args[0] === "-c" && args[2] === "sh" && String(args[1]).includes("HERDR_APP_HOME");
}

function lastImage(tree) {
  const images = nodes(tree).filter(el => el.tag === "image");
  return images.length ? String(images.at(-1).args[0]) : null;
}

test("S5 remote images prefer the local machine:path icon, then the owner icon, then the automatic logo", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-view-precedence-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const sharedPath = "data/projects-logos/shared-1-2.png";
  const localPath = "data/projects-logos/custom-local.png";
  const autoPath = "data/projects-logos/auto.png";
  const oldAppHome = globalThis.herdrStub.appHome;
  try {
    globalThis.herdrStub.appHome = () => appHome;
    const configPath = join(appHome, "projects.json");
    writeFileSync(configPath, JSON.stringify({ "box:/srv/app": { icon: localPath } }));
    const withBoth = await renderView({
      now: 1000000,
      spaces: [space("s1", "box", "/srv/app")],
      machines: [{ name: "box", layout: "ready" }],
      storage: { "projects.sharedIcons": JSON.stringify({ "box:/srv/app": sharedPath }) },
    });
    try {
      const tree = withBoth.cx.call(c => withBoth.view.render(c));
      assert.equal(lastImage(tree), localPath);
    } finally {
      withBoth.restore();
    }

    writeFileSync(configPath, "{}");
    const withShared = await renderView({
      now: 1000000,
      spaces: [space("s1", "box", "/srv/app")],
      machines: [{ name: "box", layout: "ready" }],
      storage: { "projects.sharedIcons": JSON.stringify({ "box:/srv/app": sharedPath }) },
    });
    try {
      const tree = withShared.cx.call(c => withShared.view.render(c));
      assert.equal(lastImage(tree), sharedPath);
    } finally {
      withShared.restore();
    }

    const onlyAuto = await renderView({
      now: 1000000,
      spaces: [space("s1", "box", "/srv/app")],
      machines: [{ name: "box", layout: "ready" }],
    });
    try {
      onlyAuto.view.lookups.logo = () => autoPath;
      const tree = onlyAuto.cx.call(c => onlyAuto.view.render(c));
      assert.equal(lastImage(tree), autoPath);
    } finally {
      onlyAuto.restore();
    }

    const localProject = await renderView({
      now: 1000000,
      spaces: [space("s1", null, "/home/me/repo")],
      storage: { "projects.sharedIcons": JSON.stringify({ "box:/home/me/repo": sharedPath }) },
    });
    try {
      localProject.view.lookups.logo = () => autoPath;
      const tree = localProject.cx.call(c => localProject.view.render(c));
      assert.equal(lastImage(tree), autoPath);
    } finally {
      localProject.restore();
    }
  } finally {
    globalThis.herdrStub.appHome = oldAppHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("S6 view queries on connect, after a config bump and at most once per 60 seconds while visible", async () => {
  const env = setup({
    now: 1000000,
    spaces: [space("s1", "box", "/srv/app")],
    machines: [{ name: "box", layout: "ready" }],
  });
  let reads = 0;
  globalThis.herdrStub.exec = async (command, args, options = {}) => {
    if (isSharedRead(command, args, options)) {
      reads++;
      return sharedReadResult({});
    }
    return { code: 1, stdout: "", stderr: "not needed" };
  };
  try {
    const { cx, clock } = env;
    const view = new Projects();
    cx.call(c => view.init({}, c));
    await cx.flush();
    assert.equal(reads, 0);
    cx.call(c => view.render(c));
    await cx.flush();
    assert.equal(reads, 1);
    for (let i = 0; i < 3; i++) {
      cx.call(c => view.render(c));
      await cx.flush();
    }
    assert.equal(reads, 1);
    clock.advance(59999);
    await cx.flush();
    assert.equal(reads, 1);
    clock.advance(1);
    await cx.flush();
    assert.equal(reads, 2);

    const oldWindow = globalThis.herdrStub.window;
    globalThis.herdrStub.window = () => ({ platform: "linux", visible: false });
    cx.call(c => view.render(c));
    clock.advance(120000);
    await cx.flush();
    assert.equal(reads, 2);
    globalThis.herdrStub.window = oldWindow;
    cx.call(c => view.render(c));
    await cx.flush();
    clock.advance(60000);
    await cx.flush();
    assert.equal(reads, 3);

    globalThis.herdrStub.setShared("projects.config", 1);
    cx.call(c => view.render(c));
    await cx.flush();
    assert.equal(reads, 4);
  } finally {
    env.restore();
  }
});

test("S12 the project menu reports hasIcon when the owner or this computer has an icon", async () => {
  const sharedPath = "data/projects-logos/shared-1-2.png";
  const sharedEnv = await renderView({
    now: 1000000,
    spaces: [space("s1", "box", "/srv/app")],
    machines: [{ name: "box", layout: "ready" }],
    storage: { "projects.sharedIcons": JSON.stringify({ "box:/srv/app": sharedPath }) },
  });
  try {
    const tree = sharedEnv.cx.call(c => sharedEnv.view.render(c));
    const row = byId(tree, "project-0");
    sharedEnv.cx.call(c => row.mouseDown.right({}, c));
    assert.equal(globalThis.herdrStub.overlays.at(-1).props.hasIcon, true);
  } finally {
    sharedEnv.restore();
  }

  const localPath = "data/projects-logos/custom-local.png";
  const root = mkdtempSync(join(tmpdir(), "projects-view-hasicon-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const configPath = join(appHome, "projects.json");
  writeFileSync(configPath, JSON.stringify({ "box:/srv/app": { icon: localPath } }));
  const oldAppHome = globalThis.herdrStub.appHome;
  try {
    globalThis.herdrStub.appHome = () => appHome;
    const localEnv = await renderView({
      now: 1000000,
      spaces: [space("s1", "box", "/srv/app")],
      machines: [{ name: "box", layout: "ready" }],
    });
    try {
      const tree = localEnv.cx.call(c => localEnv.view.render(c));
      const row = byId(tree, "project-0");
      localEnv.cx.call(c => row.mouseDown.right({}, c));
      assert.equal(globalThis.herdrStub.overlays.at(-1).props.hasIcon, true);
    } finally {
      localEnv.restore();
    }
    writeFileSync(configPath, "{}");
    const noneEnv = await renderView({
      now: 1000000,
      spaces: [space("s1", "box", "/srv/app")],
      machines: [{ name: "box", layout: "ready" }],
    });
    try {
      const tree = noneEnv.cx.call(c => noneEnv.view.render(c));
      const row = byId(tree, "project-0");
      noneEnv.cx.call(c => row.mouseDown.right({}, c));
      assert.equal(globalThis.herdrStub.overlays.at(-1).props.hasIcon, false);
    } finally {
      noneEnv.restore();
    }
  } finally {
    globalThis.herdrStub.appHome = oldAppHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("S7 local projects.json is re-read at most every 60 seconds while visible and bad reads keep the last good config", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-view-config-poll-"));
  const appHome = join(root, "app");
  mkdirSync(appHome);
  const configPath = join(appHome, "projects.json");
  const firstIcon = "data/projects-logos/custom-1-2.png";
  const secondIcon = "data/projects-logos/custom-3-4.png";
  writeFileSync(configPath, JSON.stringify({ "/home/me/repo": { icon: firstIcon } }));
  const env = setup({
    now: 1000000,
    spaces: [space("s1", null, "/home/me/repo")],
  });
  const oldAppHome = globalThis.herdrStub.appHome;
  let configReads = 0;
  let failReads = false;
  try {
    globalThis.herdrStub.appHome = () => appHome;
    globalThis.herdrStub.readTextFile = async path => {
      if (path === configPath) {
        configReads++;
        if (failReads) throw new Error("read failed");
      }
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    };
    const { cx, clock } = env;
    const view = new Projects();
    cx.call(c => view.init({}, c));
    await cx.flush();
    assert.equal(configReads, 1);
    let tree = cx.call(c => view.render(c));
    assert.equal(lastImage(tree), firstIcon);
    writeFileSync(configPath, JSON.stringify({ "/home/me/repo": { icon: secondIcon } }));
    for (let i = 0; i < 3; i++) cx.call(c => view.render(c));
    await cx.flush();
    assert.equal(configReads, 1);
    clock.advance(59999);
    await cx.flush();
    assert.equal(configReads, 1);
    clock.advance(1);
    await cx.flush();
    assert.equal(configReads, 2);
    tree = cx.call(c => view.render(c));
    assert.equal(lastImage(tree), secondIcon);

    writeFileSync(configPath, "{ broken");
    clock.advance(60000);
    await cx.flush();
    assert.equal(configReads, 3);
    tree = cx.call(c => view.render(c));
    assert.equal(lastImage(tree), secondIcon);

    failReads = true;
    clock.advance(60000);
    await cx.flush();
    assert.equal(configReads, 4);
    tree = cx.call(c => view.render(c));
    assert.equal(lastImage(tree), secondIcon);
  } finally {
    env.restore();
    globalThis.herdrStub.appHome = oldAppHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Master star is offered only where its skill is installed", async () => {
  for (const installed of [true, false]) {
    const env = setup({
      spaces: [space("s1", null, "/home/test/work")],
      panes: [pane("a1", "s1"), pane("a2", "s1")],
      agents: [agent("a1", "s1", "idle"), agent("a2", "s1", "idle")],
    });
    globalThis.herdrStub.readTextFile = async path =>
      installed && path === "/home/test/.agents/skills/herdr-master/SKILL.md" ? "skill" : null;
    const view = new Projects();
    env.cx.call(cx => view.init({}, cx));
    await env.cx.flush();
    env.cx.call(cx => view.render(cx));
    const tooltips = () => nodes(env.cx.call(cx => view.render(cx))).map(el => el.tooltipText).filter(text => /Master/.test(text ?? ""));
    assert.deepEqual(tooltips(), []);
    const row = nodes(env.cx.call(cx => view.render(cx))).find(el => el.idVal?.startsWith("project-item-") && el.onHover);
    env.cx.call(cx => row.onHover(true, cx));
    env.clock.advance?.(500);
    await env.cx.flush();
    assert.deepEqual(tooltips(), installed ? ["Set as Master"] : []);
  }
});

test("a session in a removed folder says so and the project keeps its name", async () => {
  const removed = "/home/test/work/.git/wt/trash/task-1 (deleted)";
  const { tree, restore } = await renderView({
    spaces: [{ ...space("s1", null, "/home/test/work"), named: false }],
    panes: [pane("a1", "s1", { cwd: removed }), pane("a2", "s1")],
    agents: [agent("a1", "s1", "working"), agent("a2", "s1", "idle")],
  });
  const text = textOf(tree);
  assert.match(text, /work/);
  assert.doesNotMatch(text, /deleted|trash/);
  assert.equal(text.match(/folder removed/g).length, 1);
  assert.equal(byId(tree, `project-item-${hash("a1")}`).height, 38);
  assert.equal(byId(tree, `project-item-${hash("a2")}`).height, 30);
  restore();
});
