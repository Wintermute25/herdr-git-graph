import test from "node:test";
import assert from "node:assert/strict";
import { Lookups } from "../mods/projects/lookups.js";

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

function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

function makeLookups(options = {}) {
  const clock = options.clock ?? createClock();
  const storage = options.storage ?? makeStorage();
  const layouts = options.layouts ?? [];
  const calls = [];
  const jobs = new Set();
  const state = { notifyCount: 0 };
  const spawn = fn => {
    const p = Promise.resolve().then(fn);
    jobs.add(p);
    p.then(() => jobs.delete(p), () => jobs.delete(p));
    p.catch(() => {});
    return p;
  };
  const after = (ms, fn) => clock.after(ms, fn);
  const notify = () => { state.notifyCount++; };
  const cx = {
    get notifyCount() { return state.notifyCount; },
    set notifyCount(value) { state.notifyCount = value; },
    async flush() {
      for (let i = 0; i < 200; i++) {
        await Promise.resolve();
        if (!jobs.size) {
          await Promise.resolve();
          if (!jobs.size) return;
        }
        await Promise.allSettled([...jobs]);
      }
    },
  };
  const lookups = new Lookups({
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (options.exec) return options.exec(cmd, args, opts, calls.length);
      return { code: 0, stdout: "", stderr: "" };
    },
    detectLogo: options.detectLogo ?? (async () => null),
    after,
    spawn,
    notify,
    machineLayout: () => layouts,
    storage,
    checking: () => false,
    home: () => "/home/me",
    appHome: () => "/app",
    isWindowsHost: () => false,
  });
  return { lookups, clock, storage, layouts, calls, cx };
}

test("a rejected git lookup retries 5s, 15s, 60s, then every 300s", async () => {
  const { lookups, clock, calls, cx } = makeLookups({
    exec: async () => { throw new Error("unreachable"); },
  });
  assert.equal(lookups.wantRoot("/work/repo", "box"), "/work/repo");
  lookups.pump();
  await cx.flush();
  assert.equal(calls.length, 1);
  assert.equal(lookups.root("/work/repo", "box"), "/work/repo");
  clock.advance(4999);
  await cx.flush();
  assert.equal(calls.length, 1);
  clock.advance(1);
  await cx.flush();
  assert.equal(calls.length, 2);
  clock.advance(15000);
  await cx.flush();
  assert.equal(calls.length, 3);
  clock.advance(60000);
  await cx.flush();
  assert.equal(calls.length, 4);
  clock.advance(300000);
  await cx.flush();
  assert.equal(calls.length, 5);
  clock.advance(300000);
  await cx.flush();
  assert.equal(calls.length, 6);
  clock.advance(50);
  assert.equal(cx.notifyCount, 0);
});

test("a resolved nonzero git answer is final and failed lookups wait for a ready machine", async () => {
  const { lookups, clock, calls, layouts, cx } = makeLookups({
    exec: async () => ({ code: 128, stdout: "", stderr: "not a git repository" }),
  });
  lookups.wantRoot("/work/repo", "box");
  lookups.pump();
  await cx.flush();
  assert.equal(calls.length, 1);
  clock.advance(600000);
  await cx.flush();
  assert.equal(calls.length, 1);

  layouts.push({ name: "box", layout: "loading" });
  const second = makeLookups({ layouts });
  second.lookups.wantRoot("/work/repo", "box");
  second.lookups.pump();
  await second.cx.flush();
  assert.equal(second.calls.length, 0);
  layouts[0].layout = "ready";
  second.lookups.setMachines(layouts);
  second.lookups.pump();
  await second.cx.flush();
  assert.equal(second.calls.length, 1);
});

test("a changed root notifies once, a same root notifies none and results batch over 50ms", async () => {
  const { lookups, clock, calls, cx } = makeLookups({
    exec: async (cmd, args, opts) => {
      if (opts.cwd === "/work/repo") return { code: 0, stdout: ".git", stderr: "" };
      return { code: 0, stdout: "../../srv/project/.git", stderr: "" };
    },
  });
  lookups.wantRoot("/work/repo", null);
  lookups.wantRoot("/other", null);
  lookups.pump();
  await cx.flush();
  assert.equal(calls.length, 2);
  assert.equal(lookups.root("/work/repo", null), "/work/repo");
  assert.equal(lookups.root("/other", null), "/srv/project");
  clock.advance(49);
  assert.equal(cx.notifyCount, 0);
  clock.advance(1);
  assert.equal(cx.notifyCount, 1);
});

test("at most four execs run per machine and the queue moves on", async () => {
  const pending = [];
  const { lookups, calls, cx } = makeLookups({
    exec: () => new Promise(resolve => {
      pending.push(() => resolve({ code: 0, stdout: ".git", stderr: "" }));
    }),
  });
  for (let i = 0; i < 7; i++) lookups.wantRoot(`/work/${i}`, "box");
  lookups.pump();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.opts.on === "box"));
  pending.splice(0, 4).forEach(fn => fn());
  for (let i = 0; i < 20 && calls.length < 7; i++) {
    await Promise.resolve();
  }
  assert.equal(calls.length, 7);
  pending.splice(0).forEach(fn => fn());
  await cx.flush();
});

test("logos stay final when found, retry after ten minutes when missing and back off when unreachable", async () => {
  let mode = "found";
  let count = 0;
  const { lookups, clock, storage, cx } = makeLookups({
    detectLogo: async () => {
      count++;
      if (mode === "found") return "data/projects-logos/a.svg";
      if (mode === "missing") return null;
      throw new Error("offline");
    },
  });
  lookups.wantLogo("/work/repo", "box");
  lookups.pump();
  await cx.flush();
  assert.equal(count, 1);
  assert.equal(lookups.logo("/work/repo", "box"), "data/projects-logos/a.svg");
  assert.deepEqual(JSON.parse(storage.data.get("projects.logos")), { "box:/work/repo": "data/projects-logos/a.svg" });
  lookups.wantLogo("/work/repo", "box");
  lookups.pump();
  await cx.flush();
  assert.equal(count, 1);

  mode = "missing";
  const missing = makeLookups({ detectLogo: async () => { count++; return null; } });
  missing.lookups.wantLogo("/work/none", null);
  missing.lookups.pump();
  await missing.cx.flush();
  assert.equal(count, 2);
  missing.clock.advance(599999);
  await missing.cx.flush();
  assert.equal(count, 2);
  missing.clock.advance(1);
  await missing.cx.flush();
  assert.equal(count, 3);
  assert.equal(missing.lookups.logo("/work/none", null), null);

  mode = "offline";
  const offline = makeLookups({ detectLogo: async () => { count++; throw new Error("offline"); } });
  offline.lookups.wantLogo("/work/off", "box");
  offline.lookups.pump();
  await offline.cx.flush();
  assert.equal(count, 4);
  offline.clock.advance(5000);
  await offline.cx.flush();
  assert.equal(count, 5);
  offline.clock.advance(15000);
  await offline.cx.flush();
  assert.equal(count, 6);
  offline.clock.advance(60000);
  await offline.cx.flush();
  assert.equal(count, 7);
  offline.clock.advance(300000);
  await offline.cx.flush();
  assert.equal(count, 8);
});

test("persisted logos show at once while offline and still verify once per session", async () => {
  const storage = makeStorage({ "projects.logos": JSON.stringify({ "box:/work/repo": "data/projects-logos/old.png" }) });
  let count = 0;
  const offline = makeLookups({
    storage,
    detectLogo: async () => { count++; throw new Error("offline"); },
  });
  assert.equal(offline.lookups.logo("/work/repo", "box"), "data/projects-logos/old.png");
  offline.lookups.wantLogo("/work/repo", "box");
  offline.lookups.pump();
  await offline.cx.flush();
  assert.equal(count, 1);
  assert.equal(offline.lookups.logo("/work/repo", "box"), "data/projects-logos/old.png");

  const online = makeLookups({
    storage,
    detectLogo: async () => { count++; return "data/projects-logos/old.png"; },
  });
  online.lookups.wantLogo("/work/repo", "box");
  online.lookups.pump();
  await online.cx.flush();
  assert.equal(count, 2);
  online.lookups.wantLogo("/work/repo", "box");
  online.lookups.pump();
  await online.cx.flush();
  assert.equal(count, 2);
  online.clock.advance(50);
  assert.equal(online.cx.notifyCount, 0);
});

test("prune drops roots and unpersisted logo state for gone spaces", async () => {
  const { lookups, cx } = makeLookups();
  lookups.wantRoot("/work/old", null);
  lookups.wantLogo("/work/old", null);
  lookups.pump();
  await cx.flush();
  lookups.prune(new Set(), new Set());
  assert.equal(lookups.rootEntries.size, 0);
  assert.equal(lookups.logoEntries.size, 0);
});
