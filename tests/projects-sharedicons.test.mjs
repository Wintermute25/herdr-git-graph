import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./helpers/herdr.mjs";
import { hash } from "../mods/projects/paths.js";
import { MAX_ICON_BYTES, iconKey } from "../mods/projects/icons.js";
import { resetRemoteIcon, saveRemoteIcon, SharedIcons } from "../mods/projects/sharedicons.js";

const { chooseIcon, resetIcon } = await import("../mods/projects/iconmenu.js");

const readText = async path => existsSync(path)
  ? new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))
  : null;

const writeText = async (path, text, expected) => {
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (current !== expected) throw new Error("stale write");
  writeFileSync(path, text);
  return null;
};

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

function makeExec({ machines = {}, before = null, baseEnv = process.env } = {}) {
  const calls = [];
  const exec = (command, args, options = {}) => {
    const call = { command, args, options };
    calls.push(call);
    return new Promise((resolve, reject) => {
      const machine = options.on ? machines[options.on] : null;
      const env = options.on && machine
        ? { ...baseEnv, HOME: machine.home, ...(machine.appHomeEnv ? { HERDR_APP_HOME: machine.appHomeEnv } : {}) }
        : baseEnv;
      if (options.on && env.HERDR_APP_HOME === undefined) delete env.HERDR_APP_HOME;
      const run = () => {
        if (options.on && (!machine || machine.reject)) {
          if (machine?.reject) reject(new Error("offline"));
          else resolve({ code: 127, stdout: "", stderr: "no machine" });
          return;
        }
        execFile(command, args, { cwd: options.cwd, timeout: options.timeout, env, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
          resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr });
        });
      };
      if (before) {
        const outcome = before(call, { resolve, reject, run, env });
        if (outcome === "stop") return;
        if (outcome && typeof outcome === "object" && Object.hasOwn(outcome, "resolve")) {
          resolve(outcome.resolve);
          return;
        }
        if (outcome && typeof outcome === "object" && Object.hasOwn(outcome, "reject")) {
          reject(outcome.reject);
          return;
        }
      }
      if (machine?.before) {
        const outcome = machine.before(call, { resolve, reject, run, env });
        if (outcome === "stop") return;
        if (outcome && typeof outcome === "object" && Object.hasOwn(outcome, "resolve")) {
          resolve(outcome.resolve);
          return;
        }
        if (outcome && typeof outcome === "object" && Object.hasOwn(outcome, "reject")) {
          reject(outcome.reject);
          return;
        }
      }
      run();
    });
  };
  return { exec, calls };
}

function makeMachine(root, name, { customAppHome = false, reject = false } = {}) {
  const home = join(root, `home ${name} 'quote'`);
  const appHome = customAppHome ? join(root, `app home ${name} 'quote'`) : join(home, ".config", "herdr-app");
  mkdirSync(home, { recursive: true });
  return { name, home, appHome, appHomeEnv: customAppHome ? appHome : null, reject };
}

function writeMachineConfig(machine, value) {
  mkdirSync(machine.appHome, { recursive: true });
  const path = join(machine.appHome, "projects.json");
  writeFileSync(path, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

function writeMachineIcon(machine, rel, content) {
  const path = join(machine.appHome, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function project(machine, rootPath, baseName, key = `${machine ?? "local"}:${rootPath}`) {
  return { key, machine, rootPath, baseName };
}

function makeShared({ exec, appHome, storage = makeStorage(), clock = createClock(), checking = () => false } = {}) {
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
  const shared = new SharedIcons({
    exec,
    readTextFile: readText,
    writeTextFile: writeText,
    storage,
    spawn,
    after,
    notify,
    checking,
    appHome: () => appHome,
    isWindowsHost: () => false,
  });
  const flush = async () => {
    for (let i = 0; i < 400; i++) {
      await new Promise(resolve => setImmediate(resolve));
      if (!jobs.size) return;
      await Promise.allSettled([...jobs]);
    }
  };
  return {
    shared,
    clock,
    storage,
    flush,
    get notifyCount() { return state.notifyCount; },
  };
}

function fixture(name = "shared-icons-") {
  const root = mkdtempSync(join(tmpdir(), name));
  const appHome = join(root, "local app 'home'");
  const sourceDir = join(root, "sources");
  mkdirSync(appHome, { recursive: true });
  mkdirSync(sourceDir, { recursive: true });
  return { root, appHome, sourceDir };
}

function localExec(baseEnv = process.env, machines = {}) {
  const { exec, calls } = makeExec({ machines, baseEnv });
  return { exec, calls };
}

function remoteArgsLimitOk(calls) {
  for (const call of calls) {
    let total = 0;
    for (const arg of call.args ?? []) {
      const bytes = Buffer.byteLength(String(arg), "utf8");
      assert.ok(bytes <= 96 * 1024, `argument too large: ${bytes}`);
      total += bytes;
    }
    assert.ok(total <= 1024 * 1024, `arguments too large: ${total}`);
  }
}

test("S1 reads each connected remote machine once for several projects", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box", { customAppHome: true });
    writeMachineConfig(machine, {});
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const { shared, flush } = makeShared({ exec, appHome: fx.appHome });
    shared.update({
      projects: [
        project("box", "/srv/app", "app", "s1"),
        project("box", "/srv/other", "other", "s2"),
        project(null, "/home/me/local", "local", "s3"),
      ],
      connected: ["box"],
      visible: true,
    });
    await flush();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "sh");
    assert.equal(calls[0].args[0], "-c");
    assert.equal(calls[0].args[1], calls[0].args[1]);
    assert.equal(calls[0].args[2], "sh");
    assert.equal(calls[0].options.on, "box");
    assert.equal(calls[0].options.timeout, 15000);
    shared.update({
      projects: [
        project("box", "/srv/app", "app", "s1"),
        project("box", "/srv/other", "other", "s2"),
      ],
      connected: ["box"],
      visible: true,
    });
    await flush();
    assert.equal(calls.length, 1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S2 matches the owner override with the owner home and quotes in paths", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box", { customAppHome: true });
    const rootPath = "/srv/my 'quoted' app";
    const icon = "data/projects-logos/my 'icon' file.png";
    writeMachineConfig(machine, { "/srv/my 'quoted' app": { icon } });
    writeMachineIcon(machine, icon, "quoted-bytes");
    const { exec } = makeExec({ machines: { box: machine } });
    const { shared, flush, storage } = makeShared({ exec, appHome: fx.appHome });
    shared.update({ projects: [project("box", rootPath, "app")], connected: ["box"], visible: true });
    await flush();
    const cached = shared.iconFor(rootPath, "box");
    assert.match(cached, /^data\/projects-logos\/shared-\d+-\d+\.png$/);
    assert.equal(readFileSync(join(fx.appHome, cached), "utf8"), "quoted-bytes");
    assert.deepEqual(JSON.parse(storage.data.get("projects.sharedIcons")), {
      [iconKey(rootPath, "box")]: cached,
    });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S3 ignores absolute, parent, backslash, control and unsupported owner icons", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    const entries = {
      "/srv/a": { icon: "../escape.png" },
      "/srv/b": { icon: "/etc/icon.png" },
      "/srv/c": { icon: "data\\icon.png" },
      "/srv/d": { icon: "data/line\nbreak.png" },
      "/srv/e": { icon: "data/icon.txt" },
      "/srv/f": { icon: "C:/drive/icon.png" },
    };
    writeMachineConfig(machine, entries);
    const projects = Object.keys(entries).map((rootPath, index) => project("box", rootPath, `p${index}`));
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const { shared, flush } = makeShared({ exec, appHome: fx.appHome });
    shared.update({ projects, connected: ["box"], visible: true });
    await flush();
    assert.equal(calls.length, 1);
    for (const rootPath of Object.keys(entries)) {
      assert.equal(shared.iconFor(rootPath, "box"), null);
    }
    const logoDir = join(fx.appHome, "data", "projects-logos");
    assert.equal(existsSync(logoDir), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S4 caches owner icons, fetches only missing ones, rejects too large and removes only old shared files", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box", { customAppHome: true });
    const rootPath = "/srv/app";
    const iconOne = "data/projects-logos/one.png";
    const iconTwo = "data/projects-logos/two.png";
    writeMachineIcon(machine, iconOne, "one-bytes");
    writeMachineIcon(machine, iconTwo, "two-bytes");
    writeMachineConfig(machine, { [rootPath]: { icon: iconOne } });
    const logoDir = join(fx.appHome, "data", "projects-logos");
    mkdirSync(logoDir, { recursive: true });
    writeFileSync(join(logoDir, "keep.png"), "keep");
    writeFileSync(join(logoDir, "shared-999-999.png"), "other");
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const ctx = makeShared({ exec, appHome: fx.appHome });
    const { shared, flush } = ctx;
    shared.update({ projects: [project("box", rootPath, "app")], connected: ["box"], visible: true });
    await flush();
    const one = shared.iconFor(rootPath, "box");
    const expectedOne = `data/projects-logos/shared-${hash(`box:${rootPath}`)}-${hash(iconOne)}.png`;
    assert.equal(one, expectedOne);
    assert.equal(readFileSync(join(fx.appHome, one), "utf8"), "one-bytes");
    const notifyAfterOne = ctx.notifyCount;
    const callsAfterOne = calls.length;
    shared.update({ projects: [project("box", rootPath, "app")], connected: ["box"], visible: true, force: true });
    await flush();
    assert.equal(calls.length, callsAfterOne + 1);
    assert.equal(shared.iconFor(rootPath, "box"), expectedOne);
    assert.equal(ctx.notifyCount, notifyAfterOne);

    writeMachineConfig(machine, { [rootPath]: { icon: iconTwo } });
    shared.update({ projects: [project("box", rootPath, "app")], connected: ["box"], visible: true, force: true });
    await flush();
    const two = shared.iconFor(rootPath, "box");
    assert.match(two, /shared-\d+-\d+\.png$/);
    assert.notEqual(two, one);
    assert.equal(readFileSync(join(fx.appHome, two), "utf8"), "two-bytes");
    assert.equal(existsSync(join(fx.appHome, one)), false);
    assert.equal(existsSync(join(logoDir, "keep.png")), true);
    assert.equal(existsSync(join(logoDir, "shared-999-999.png")), true);
    assert.equal(ctx.notifyCount, notifyAfterOne + 1);

    writeMachineConfig(machine, { [rootPath]: {} });
    shared.update({ projects: [project("box", rootPath, "app")], connected: ["box"], visible: true, force: true });
    await flush();
    assert.equal(shared.iconFor(rootPath, "box"), null);
    assert.equal(existsSync(join(fx.appHome, two)), false);
    assert.equal(existsSync(join(logoDir, "keep.png")), true);
    assert.equal(existsSync(join(logoDir, "shared-999-999.png")), true);
    assert.equal(ctx.notifyCount, notifyAfterOne + 2);

    const bigMachine = makeMachine(fx.root, "big", { customAppHome: true });
    writeMachineConfig(bigMachine, { "/srv/big": { icon: "data/projects-logos/big.png" } });
    writeMachineIcon(bigMachine, "data/projects-logos/big.png", Buffer.alloc(MAX_ICON_BYTES + 1));
    const big = makeExec({ machines: { big: bigMachine } });
    const bigShared = makeShared({ exec: big.exec, appHome: join(fx.root, "big local") });
    bigShared.shared.update({ projects: [project("big", "/srv/big", "big")], connected: ["big"], visible: true });
    await bigShared.flush();
    assert.equal(bigShared.shared.iconFor("/srv/big", "big"), null);
    assert.equal(existsSync(join(fx.root, "big local", "data", "projects-logos")), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S6 queries on connect, only every 60s while visible, skips hidden, offline and checking, keeps failed icons and persists", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineConfig(machine, { "/srv/app": { icon: "data/projects-logos/a.png" } });
    writeMachineIcon(machine, "data/projects-logos/a.png", "a-bytes");
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const remoteCount = () => calls.filter(call => call.options.on === "box").length;
    let checking = false;
    const clock = createClock();
    const storage = makeStorage();
    const shared = makeShared({ exec, appHome: fx.appHome, clock, storage, checking: () => checking });
    shared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: [], visible: true });
    await shared.flush();
    assert.equal(remoteCount(), 0);
    shared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true });
    await shared.flush();
    assert.equal(remoteCount(), 2);
    const icon = shared.shared.iconFor("/srv/app", "box");
    assert.match(icon, /shared-\d+-\d+\.png$/);
    assert.equal(shared.notifyCount, 1);
    assert.deepEqual(JSON.parse(storage.data.get("projects.sharedIcons")), {
      "box:/srv/app": icon,
    });
    shared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true });
    await shared.flush();
    assert.equal(remoteCount(), 2);
    assert.equal(shared.notifyCount, 1);
    clock.advance(59999);
    await shared.flush();
    assert.equal(remoteCount(), 2);
    clock.advance(1);
    await shared.flush();
    assert.equal(remoteCount(), 3);
    assert.equal(shared.notifyCount, 1);

    shared.shared.setVisible(false);
    clock.advance(60000);
    await shared.flush();
    assert.equal(remoteCount(), 3);
    checking = true;
    shared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true, force: true });
    clock.advance(60000);
    await shared.flush();
    assert.equal(remoteCount(), 3);
    checking = false;
    shared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true });
    await shared.flush();
    assert.equal(remoteCount(), 4);
    assert.equal(shared.shared.iconFor("/srv/app", "box"), icon);

    const failing = makeExec({ machines: { box: { ...machine, reject: true } } });
    const failingShared = makeShared({ exec: failing.exec, appHome: fx.appHome, storage, clock: createClock() });
    failingShared.shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true, force: true });
    await failingShared.flush();
    assert.equal(failingShared.shared.iconFor("/srv/app", "box"), icon);
    assert.equal(failingShared.notifyCount, 0);

    const restarted = makeShared({ exec: makeExec({ machines: { box: machine } }).exec, appHome: fx.appHome, storage, clock: createClock() });
    assert.equal(restarted.shared.iconFor("/srv/app", "box"), icon);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S8 writes the image and icon on the owner, keeps unrelated data and cleans the local machine override", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box", { customAppHome: true });
    const rootPath = "/srv/app";
    writeMachineConfig(machine, {
      "other:key": { name: "Other", color: "ansi2" },
      [rootPath]: { name: "Mine", color: "ansi4", icon: "data/projects-logos/custom-111-222.png" },
    });
    writeMachineIcon(machine, "data/projects-logos/custom-111-222.png", "old");
    writeMachineIcon(machine, "data/projects-logos/custom-999-888.png", "unrelated");
    writeMachineIcon(machine, "data/projects-logos/keep.png", "keep");
    mkdirSync(fx.appHome, { recursive: true });
    const localConfig = join(fx.appHome, "projects.json");
    writeFileSync(localConfig, JSON.stringify({
      "box:/srv/app": { name: "LocalName", icon: "data/projects-logos/custom-1-2.png" },
      keep: { name: "Keep" },
    }, null, 2));
    mkdirSync(join(fx.appHome, "data", "projects-logos"), { recursive: true });
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-1-2.png"), "local-old");
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-3-4.png"), "local-keep");
    const sourceBytes = Buffer.alloc(300 * 1024);
    for (let i = 0; i < sourceBytes.length; i++) sourceBytes[i] = (i * 37) % 256;
    const sourcePath = join(fx.sourceDir, "logo.png");
    writeFileSync(sourcePath, sourceBytes);
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const result = await saveRemoteIcon({
      sourcePath,
      rootPath,
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 777777,
    });
    assert.equal(result.status, "saved");
    assert.equal(result.key, "box:/srv/app");
    assert.equal(result.icon, `data/projects-logos/custom-${hash(rootPath)}-777777.png`);
    const savedBytes = readFileSync(join(machine.appHome, result.icon));
    assert.equal(savedBytes.length, sourceBytes.length);
    assert.equal(savedBytes.equals(sourceBytes), true);
    const ownerConfig = JSON.parse(readFileSync(join(machine.appHome, "projects.json"), "utf8"));
    assert.deepEqual(ownerConfig["other:key"], { name: "Other", color: "ansi2" });
    assert.deepEqual(ownerConfig[rootPath], { name: "Mine", color: "ansi4", icon: result.icon });
    assert.equal(existsSync(join(machine.appHome, "data/projects-logos/custom-111-222.png")), false);
    assert.equal(existsSync(join(machine.appHome, "data/projects-logos/custom-999-888.png")), true);
    assert.equal(existsSync(join(machine.appHome, "data/projects-logos/keep.png")), true);
    const local = JSON.parse(readFileSync(localConfig, "utf8"));
    assert.deepEqual(local["box:/srv/app"], { name: "LocalName" });
    assert.deepEqual(local.keep, { name: "Keep" });
    assert.equal(existsSync(join(fx.appHome, "data/projects-logos/custom-1-2.png")), false);
    assert.equal(existsSync(join(fx.appHome, "data/projects-logos/custom-3-4.png")), true);
    const leftovers = readdirSync(join(machine.appHome, "data/projects-logos")).filter(name => name.startsWith(".") || name.startsWith(".tmp-"));
    assert.deepEqual(leftovers, []);
    remoteArgsLimitOk(calls);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S8 rasterizes svg icons here before sending them to the owner", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineConfig(machine, {});
    const bin = join(fx.root, "bin");
    mkdirSync(bin);
    const resvg = join(bin, "resvg");
    writeFileSync(resvg, "#!/bin/sh\nout=\"\"\nfor last in \"$@\"; do out=\"$last\"; done\nif [ \"$out\" = \"-o\" ]; then printf 'bad' > \"$out\"; exit 0; fi\nprintf 'remote-raster' > \"$out\"\n");
    chmodSync(resvg, 0o755);
    const rsvg = join(bin, "rsvg-convert");
    writeFileSync(rsvg, "#!/bin/sh\nexit 1\n");
    chmodSync(rsvg, 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const { exec, calls } = makeExec({ machines: { box: machine }, baseEnv: env });
    const sourcePath = join(fx.sourceDir, "mark.svg");
    writeFileSync(sourcePath, "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    const result = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/svg",
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 8888,
    });
    assert.equal(result.status, "saved");
    assert.match(result.icon, /\.png$/);
    assert.equal(readFileSync(join(machine.appHome, result.icon), "utf8"), "remote-raster");
    remoteArgsLimitOk(calls);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S8 and S9 retry stale owner writes and clean temp files", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    const rootPath = "/srv/app";
    writeMachineConfig(machine, { [rootPath]: { name: "Mine" } });
    const sourcePath = join(fx.sourceDir, "logo.png");
    writeFileSync(sourcePath, "stale-bytes");
    let commitCalls = 0;
    let touched = false;
    const { exec, calls } = makeExec({
      machines: { box: machine },
      before(call) {
        if (call.options.on !== "box") return null;
        const script = String(call.args[1] ?? "");
        if (script.includes("tmp_img")) {
          commitCalls++;
          if (!touched) {
            touched = true;
            const configPath = join(machine.appHome, "projects.json");
            const current = JSON.parse(readFileSync(configPath, "utf8"));
            current.racy = { name: "Racy" };
            writeFileSync(configPath, `${JSON.stringify(current, null, 2)}\n`);
          }
        }
        return null;
      },
    });
    const result = await saveRemoteIcon({
      sourcePath,
      rootPath,
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 9999,
    });
    assert.equal(result.status, "saved");
    assert.equal(commitCalls, 2);
    const owner = JSON.parse(readFileSync(join(machine.appHome, "projects.json"), "utf8"));
    assert.deepEqual(owner.racy, { name: "Racy" });
    assert.equal(owner[rootPath].name, "Mine");
    assert.equal(owner[rootPath].icon, result.icon);
    const files = readdirSync(join(machine.appHome, "data", "projects-logos"));
    assert.equal(files.some(name => name.startsWith(".") || name.startsWith(".tmp-")), false);
    assert.equal(files.includes(`custom-${hash(rootPath)}-9999.png`), true);
    remoteArgsLimitOk(calls);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S9 invalid owner JSON changes nothing and temp files are removed after a commit failure", async () => {
  const fx = fixture();
  try {
    const brokenMachine = makeMachine(fx.root, "broken");
    const brokenText = "{ not json";
    writeMachineConfig(brokenMachine, brokenText);
    const sourcePath = join(fx.sourceDir, "logo.png");
    writeFileSync(sourcePath, "bytes");
    const brokenExec = makeExec({ machines: { broken: brokenMachine } });
    const broken = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/app",
      machine: "broken",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec: brokenExec.exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 1000,
    });
    assert.equal(broken.status, "invalid_config");
    assert.equal(readFileSync(join(brokenMachine.appHome, "projects.json"), "utf8"), brokenText);
    assert.equal(existsSync(join(brokenMachine.appHome, "data", "projects-logos")), false);

    const machine = makeMachine(fx.root, "box");
    writeMachineConfig(machine, {});
    const { exec } = makeExec({
      machines: { box: machine },
      before(call) {
        if (call.options.on === "box" && String(call.args[1] ?? "").includes("tmp_img")) {
          return { reject: new Error("commit failed") };
        }
        return null;
      },
    });
    const failed = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/fail",
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 2000,
    });
    assert.equal(failed.status, "write_failed");
    const dir = join(machine.appHome, "data", "projects-logos");
    const names = existsSync(dir) ? readdirSync(dir) : [];
    assert.equal(names.some(name => name.startsWith(".shared-upload") || name.startsWith(".tmp-")), false);
    assert.deepEqual(JSON.parse(readFileSync(join(machine.appHome, "projects.json"), "utf8")), {});
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S10 keeps a non-custom previous owner icon and does nothing else", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineConfig(machine, { "/srv/app": { icon: "data/projects-logos/keep.png" } });
    writeMachineIcon(machine, "data/projects-logos/keep.png", "keep");
    const sourcePath = join(fx.sourceDir, "logo.png");
    writeFileSync(sourcePath, "new-bytes");
    const { exec } = makeExec({ machines: { box: machine } });
    const result = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/app",
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 3000,
    });
    assert.equal(result.status, "saved");
    assert.equal(existsSync(join(machine.appHome, "data/projects-logos/keep.png")), true);
    assert.equal(existsSync(join(machine.appHome, result.icon)), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S11 falls back to saving locally with a warning when the owner exec rejects", async () => {
  const fx = fixture();
  try {
    globalThis.herdrStub.reset();
    globalThis.herdrStub.appHome = () => fx.appHome;
    globalThis.herdrStub.readTextFile = readText;
    globalThis.herdrStub.writeTextFile = writeText;
    const remoteMachine = { ...makeMachine(fx.root, "box"), reject: true };
    const { exec } = makeExec({ machines: { box: remoteMachine } });
    globalThis.herdrStub.exec = exec;
    const sourcePath = join(fx.sourceDir, "logo.png");
    writeFileSync(sourcePath, "fallback-bytes");
    globalThis.herdrStub.pickFiles = async () => [sourcePath];
    globalThis.herdrStub.propsValue = {};
    await chooseIcon({ rootPath: "/srv/app", machine: "box" });
    const local = JSON.parse(readFileSync(join(fx.appHome, "projects.json"), "utf8"));
    assert.match(local["box:/srv/app"].icon, /^data\/projects-logos\/custom-/);
    assert.equal(existsSync(join(fx.appHome, local["box:/srv/app"].icon)), true);
    assert.equal(globalThis.herdrStub.notices.length, 1);
    assert.deepEqual(globalThis.herdrStub.notices[0], {
      title: "Icon saved only on this computer",
      body: "Could not save it on box.",
      level: "warning",
    });
    assert.equal(globalThis.herdrStub.sharedCalls.filter(([key]) => key === "projects.config").length, 1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S12 removes the local override and the owner icon and notifies when the owner part fails", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    const rootPath = "/srv/app";
    writeMachineConfig(machine, { [rootPath]: { name: "Mine", icon: "data/projects-logos/custom-11-22.png" } });
    writeMachineIcon(machine, "data/projects-logos/custom-11-22.png", "old-owner");
    mkdirSync(fx.appHome, { recursive: true });
    const localConfig = join(fx.appHome, "projects.json");
    writeFileSync(localConfig, JSON.stringify({
      "box:/srv/app": { name: "Local", icon: "data/projects-logos/custom-1-2.png" },
      keep: { name: "Keep" },
    }, null, 2));
    mkdirSync(join(fx.appHome, "data", "projects-logos"), { recursive: true });
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-1-2.png"), "old-local");
    const { exec } = makeExec({ machines: { box: machine } });
    const result = await resetRemoteIcon({
      rootPath,
      machine: "box",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
    });
    assert.equal(result.status, "reset");
    assert.equal(result.ownerStatus, "reset");
    assert.equal(result.localStatus, "reset");
    const owner = JSON.parse(readFileSync(join(machine.appHome, "projects.json"), "utf8"));
    assert.deepEqual(owner[rootPath], { name: "Mine" });
    assert.equal(existsSync(join(machine.appHome, "data/projects-logos/custom-11-22.png")), false);
    const local = JSON.parse(readFileSync(localConfig, "utf8"));
    assert.deepEqual(local["box:/srv/app"], { name: "Local" });
    assert.equal(existsSync(join(fx.appHome, "data/projects-logos/custom-1-2.png")), false);
    assert.deepEqual(local.keep, { name: "Keep" });

    writeMachineConfig(machine, { [rootPath]: { name: "Mine", icon: "data/projects-logos/custom-11-22.png" } });
    writeMachineIcon(machine, "data/projects-logos/custom-11-22.png", "old-owner");
    writeFileSync(localConfig, JSON.stringify({
      "box:/srv/app": { icon: "data/projects-logos/custom-5-6.png" },
    }, null, 2));
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-5-6.png"), "old-local-2");
    globalThis.herdrStub.reset();
    globalThis.herdrStub.appHome = () => fx.appHome;
    globalThis.herdrStub.readTextFile = readText;
    globalThis.herdrStub.writeTextFile = writeText;
    const rejecting = { ...makeMachine(fx.root, "box2"), reject: true };
    globalThis.herdrStub.exec = makeExec({ machines: { box2: rejecting } }).exec;
    globalThis.herdrStub.propsValue = {};
    await resetIcon({ rootPath, machine: "box2" });
    assert.equal(globalThis.herdrStub.notices.length, 1);
    assert.deepEqual(globalThis.herdrStub.notices[0], {
      title: "Could not remove the icon",
      body: "It is still set on box2.",
      level: "warning",
    });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S13 local choose and reset behave as before", async () => {
  const fx = fixture();
  try {
    globalThis.herdrStub.reset();
    globalThis.herdrStub.appHome = () => fx.appHome;
    globalThis.herdrStub.readTextFile = readText;
    globalThis.herdrStub.writeTextFile = writeText;
    const { exec } = makeExec({});
    globalThis.herdrStub.exec = exec;
    const sourcePath = join(fx.sourceDir, "local.png");
    writeFileSync(sourcePath, "local-bytes");
    globalThis.herdrStub.pickFiles = async () => [sourcePath];
    globalThis.herdrStub.propsValue = {};
    await chooseIcon({ rootPath: "/home/me/repo", machine: null });
    const saved = JSON.parse(readFileSync(join(fx.appHome, "projects.json"), "utf8"));
    assert.match(saved["/home/me/repo"].icon, /^data\/projects-logos\/custom-/);
    assert.equal(existsSync(join(fx.appHome, saved["/home/me/repo"].icon)), true);
    assert.equal(globalThis.herdrStub.notices.length, 0);
    await resetIcon({ rootPath: "/home/me/repo", machine: null });
    const reset = JSON.parse(readFileSync(join(fx.appHome, "projects.json"), "utf8"));
    assert.equal(Object.hasOwn(reset, "/home/me/repo"), false);
    assert.equal(existsSync(join(fx.appHome, saved["/home/me/repo"].icon)), false);
    assert.equal(globalThis.herdrStub.notices.length, 0);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S8 splits large images into bounded upload batches and removes temp files after a failed batch", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "big");
    writeMachineConfig(machine, {});
    const bytes = Buffer.alloc(900 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 53) % 256;
    const sourcePath = join(fx.sourceDir, "large.png");
    writeFileSync(sourcePath, bytes);
    const uploadCalls = [];
    const { exec, calls } = makeExec({
      machines: { big: machine },
      before(call) {
        if (call.options.on === "big" && String(call.args[1] ?? "").includes('first=$3')) {
          uploadCalls.push(call);
        }
        return null;
      },
    });
    const result = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/large",
      machine: "big",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 4444,
    });
    assert.equal(result.status, "saved");
    assert.ok(uploadCalls.length >= 2);
    const saved = readFileSync(join(machine.appHome, result.icon));
    assert.equal(saved.length, bytes.length);
    assert.equal(saved.equals(bytes), true);
    remoteArgsLimitOk(calls);

    const failMachine = makeMachine(fx.root, "failbuy");
    writeMachineConfig(failMachine, { keep: { name: "Keep" } });
    let uploads = 0;
    const failing = makeExec({
      machines: { failbuy: failMachine },
      before(call) {
        if (call.options.on === "failbuy" && String(call.args[1] ?? "").includes('first=$3')) {
          uploads++;
          if (uploads === 2) return { reject: new Error("upload failed") };
        }
        return null;
      },
    });
    const failed = await saveRemoteIcon({
      sourcePath,
      rootPath: "/srv/large",
      machine: "failbuy",
      appHome: fx.appHome,
      isWindowsHost: false,
      exec: failing.exec,
      readTextFile: readText,
      writeTextFile: writeText,
      now: 5555,
    });
    assert.equal(failed.status, "write_failed");
    assert.equal(uploads, 2);
    const dir = join(failMachine.appHome, "data", "projects-logos");
    const names = existsSync(dir) ? readdirSync(dir) : [];
    assert.equal(names.some(name => name.startsWith(".shared-upload") || name.startsWith(".tmp-")), false);
    assert.deepEqual(JSON.parse(readFileSync(join(failMachine.appHome, "projects.json"), "utf8")), { keep: { name: "Keep" } });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);

test("S4 a binary icon is copied once and not fetched again on later refreshes", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineIcon(machine, "data/projects-logos/a.png", PNG_BYTES);
    writeMachineConfig(machine, { "/srv/app": { icon: "data/projects-logos/a.png" } });
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const { shared, flush, clock } = makeShared({ exec, appHome: fx.appHome });
    shared.update({ projects: [project("box", "/srv/app", "app")], connected: ["box"], visible: true });
    await flush();
    assert.deepEqual(readFileSync(join(fx.appHome, shared.iconFor("/srv/app", "box"))), PNG_BYTES);
    const before = calls.length;
    clock.advance(60000);
    await flush();
    assert.equal(calls.length, before + 1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S6 a project that shows up later is looked up at once, and only once", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineIcon(machine, "data/projects-logos/b.png", PNG_BYTES);
    writeMachineConfig(machine, { "/srv/b": { icon: "data/projects-logos/b.png" } });
    const { exec, calls } = makeExec({ machines: { box: machine } });
    const { shared, flush } = makeShared({ exec, appHome: fx.appHome });
    const a = project("box", "/srv/a", "a");
    const b = project("box", "/srv/b", "b");
    shared.update({ projects: [a], connected: ["box"], visible: true });
    await flush();
    shared.update({ projects: [a, b], connected: ["box"], visible: true });
    await flush();
    assert.ok(shared.iconFor("/srv/b", "box"));
    const before = calls.length;
    shared.update({ projects: [a, b], connected: ["box"], visible: true });
    await flush();
    assert.equal(calls.length, before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("S6 an icon chosen while a query is running is picked up right after it", async () => {
  const fx = fixture();
  try {
    const machine = makeMachine(fx.root, "box");
    writeMachineIcon(machine, "data/projects-logos/a.png", PNG_BYTES);
    writeMachineConfig(machine, {});
    let release = null;
    machine.before = (call, { run }) => {
      if (release) return null;
      release = run;
      return "stop";
    };
    const { exec } = makeExec({ machines: { box: machine } });
    const { shared, flush } = makeShared({ exec, appHome: fx.appHome });
    const projects = [project("box", "/srv/app", "app")];
    let refreshed = false;
    const query = shared.queryMachine.bind(shared);
    let runs = 0;
    shared.queryMachine = async (...args) => {
      runs++;
      if (runs === 1) {
        await query(...args);
        writeMachineConfig(machine, { "/srv/app": { icon: "data/projects-logos/a.png" } });
        return;
      }
      refreshed = true;
      await query(...args);
    };
    shared.update({ projects, connected: ["box"], visible: true });
    while (!release) await new Promise(resolve => setImmediate(resolve));
    shared.update({ projects, connected: ["box"], visible: true, force: true });
    release();
    await flush();
    assert.equal(refreshed, true);
    assert.ok(shared.iconFor("/srv/app", "box"));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
