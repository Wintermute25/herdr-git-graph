import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  iconExtension,
  iconKey,
  parseConfigText,
  resetChosenIcon,
  saveChosenIcon,
  withoutIcon,
} from "../mods/projects/icons.js";

const execWith = env => (command, args, options = {}) => new Promise(resolve => {
  execFile(command, args, { cwd: options.cwd, timeout: options.timeout, env }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr });
  });
});

const readText = async path => existsSync(path) ? readFileSync(path, "utf8") : null;

const writeText = async (path, text, expected) => {
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (current !== expected) throw new Error("stale write");
  writeFileSync(path, text);
  return null;
};

function fixture(config = null) {
  const root = mkdtempSync(join(tmpdir(), "projects-icon-"));
  const appHome = join(root, "app");
  const sourceDir = join(root, "source");
  const bin = join(root, "bin");
  mkdirSync(appHome, { recursive: true });
  mkdirSync(sourceDir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const configPath = join(appHome, "projects.json");
  if (config !== null) writeFileSync(configPath, config);
  const source = (name, content) => {
    const path = join(sourceDir, name);
    writeFileSync(path, content);
    return path;
  };
  return { root, appHome, configPath, sourceDir, bin, source };
}

const options = fixtureOptions => ({
  appHome: fixtureOptions.appHome,
  isWindowsHost: false,
  exec: execWith(process.env),
  readTextFile: readText,
  writeTextFile: writeText,
});

test("icon keys separate local root paths from remote machine paths", () => {
  assert.equal(iconKey("/home/me/repo", null), "/home/me/repo");
  assert.equal(iconKey("~/repo", "box"), "box:~/repo");
  assert.equal(iconExtension("/a/pic.PNG"), "png");
  assert.equal(iconExtension("/a/photo.webp"), "webp");
  assert.equal(iconExtension("/a/file.txt"), "");
  assert.equal(iconExtension("/a/noext"), "");
});

test("save copies the image, keeps unrelated keys and fields and updates the entry", async () => {
  const config = JSON.stringify({
    "other:key": { name: "Other", color: "ansi2" },
    "/home/me/repo": { name: "Mine", color: "ansi4" },
    app: { name: "Base" },
  }, null, 2);
  const fx = fixture(config);
  try {
    const source = fx.source("logo.png", "pngbytes");
    const result = await saveChosenIcon({
      sourcePath: source,
      rootPath: "/home/me/repo",
      machine: null,
      now: 1234567890,
      ...options(fx),
    });
    assert.equal(result.status, "saved");
    assert.equal(result.key, "/home/me/repo");
    assert.match(result.icon, /^data\/projects-logos\/custom-\d+-1234567890\.png$/);
    const copied = join(fx.appHome, result.icon);
    assert.equal(existsSync(copied), true);
    assert.equal(readFileSync(copied, "utf8"), "pngbytes");
    const saved = JSON.parse(readFileSync(fx.configPath, "utf8"));
    assert.deepEqual(saved["other:key"], { name: "Other", color: "ansi2" });
    assert.deepEqual(saved.app, { name: "Base" });
    assert.deepEqual(saved["/home/me/repo"], { name: "Mine", color: "ansi4", icon: result.icon });
    rmSync(source);
    assert.equal(existsSync(copied), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("replacing an icon writes a new custom file and removes the previous one", async () => {
  const fx = fixture("{}");
  try {
    const first = fx.source("first.png", "first");
    const one = await saveChosenIcon({
      sourcePath: first,
      rootPath: "/home/me/repo",
      machine: null,
      now: 1000,
      ...options(fx),
    });
    assert.equal(one.status, "saved");
    const second = fx.source("second.jpg", "second");
    const two = await saveChosenIcon({
      sourcePath: second,
      rootPath: "/home/me/repo",
      machine: null,
      now: 2000,
      ...options(fx),
    });
    assert.equal(two.status, "saved");
    assert.match(two.icon, /\.jpg$/);
    assert.equal(existsSync(join(fx.appHome, one.icon)), false);
    assert.equal(existsSync(join(fx.appHome, two.icon)), true);
    assert.equal(JSON.parse(readFileSync(fx.configPath, "utf8"))["/home/me/repo"].icon, two.icon);
    const custom = readdirSync(join(fx.appHome, "data", "projects-logos")).filter(name => name.startsWith("custom-"));
    assert.equal(custom.length, 1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("reset removes only icon, drops an empty entry, keeps other fields and deletes the custom file", async () => {
  const fx = fixture(JSON.stringify({
    "/home/me/repo": { icon: "data/projects-logos/custom-1-2.png" },
    "/home/me/other": { name: "Other", icon: "data/projects-logos/custom-3-4.png", color: "ansi1" },
    "/home/me/external": { icon: "/tmp/picture.png" },
  }, null, 2));
  try {
    mkdirSync(join(fx.appHome, "data", "projects-logos"), { recursive: true });
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-1-2.png"), "x");
    writeFileSync(join(fx.appHome, "data", "projects-logos", "custom-3-4.png"), "y");
    const one = await resetChosenIcon({
      rootPath: "/home/me/repo",
      machine: null,
      ...options(fx),
    });
    assert.equal(one.status, "reset");
    assert.equal(existsSync(join(fx.appHome, "data", "projects-logos", "custom-1-2.png")), false);
    let saved = JSON.parse(readFileSync(fx.configPath, "utf8"));
    assert.equal(Object.hasOwn(saved, "/home/me/repo"), false);
    const two = await resetChosenIcon({
      rootPath: "/home/me/other",
      machine: null,
      ...options(fx),
    });
    assert.equal(two.status, "reset");
    saved = JSON.parse(readFileSync(fx.configPath, "utf8"));
    assert.deepEqual(saved["/home/me/other"], { name: "Other", color: "ansi1" });
    assert.equal(existsSync(join(fx.appHome, "data", "projects-logos", "custom-3-4.png")), false);
    const three = await resetChosenIcon({
      rootPath: "/home/me/external",
      machine: null,
      ...options(fx),
    });
    assert.equal(three.status, "reset");
    saved = JSON.parse(readFileSync(fx.configPath, "utf8"));
    assert.equal(Object.hasOwn(saved, "/home/me/external"), false);
    const without = withoutIcon({ a: { icon: "x", name: "n" } }, "a");
    assert.deepEqual(without.config, { a: { name: "n" } });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("wrong type and files over 5 MB change nothing", async () => {
  const fx = fixture('{"keep":{"name":"Keep"}}');
  try {
    const wrong = fx.source("picture.bmp", "bmp");
    const bad = await saveChosenIcon({
      sourcePath: wrong,
      rootPath: "/home/me/repo",
      machine: null,
      now: 1000,
      ...options(fx),
    });
    assert.equal(bad.status, "bad_type");
    assert.equal(readFileSync(fx.configPath, "utf8"), '{"keep":{"name":"Keep"}}');
    assert.equal(existsSync(join(fx.appHome, "data", "projects-logos")), false);

    const huge = fx.source("huge.png", Buffer.alloc(5 * 1024 * 1024 + 1));
    const tooBig = await saveChosenIcon({
      sourcePath: huge,
      rootPath: "/home/me/repo",
      machine: null,
      now: 2000,
      ...options(fx),
    });
    assert.equal(tooBig.status, "too_big");
    assert.equal(readFileSync(fx.configPath, "utf8"), '{"keep":{"name":"Keep"}}');
    assert.equal(existsSync(join(fx.appHome, "data", "projects-logos")), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("invalid JSON is never overwritten", async () => {
  const broken = "{ not json";
  const fx = fixture(broken);
  try {
    const source = fx.source("logo.png", "pngbytes");
    const saved = await saveChosenIcon({
      sourcePath: source,
      rootPath: "/home/me/repo",
      machine: null,
      now: 1000,
      ...options(fx),
    });
    assert.equal(saved.status, "invalid_config");
    assert.equal(readFileSync(fx.configPath, "utf8"), broken);
    assert.equal(existsSync(join(fx.appHome, "data", "projects-logos")), false);
    const reset = await resetChosenIcon({
      rootPath: "/home/me/repo",
      machine: null,
      ...options(fx),
    });
    assert.equal(reset.status, "invalid_config");
    assert.equal(readFileSync(fx.configPath, "utf8"), broken);
    assert.equal(parseConfigText(broken).ok, false);
    assert.deepEqual(parseConfigText(null), { ok: true, config: {} });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("remote icons use the machine:rootPath key", async () => {
  const fx = fixture(JSON.stringify({
    "box:~/code/app": { name: "Remote", icon: "data/projects-logos/custom-1-2.png" },
    "~/code/app": { name: "Local" },
  }, null, 2));
  try {
    const source = fx.source("logo.png", "remote");
    const result = await saveChosenIcon({
      sourcePath: source,
      rootPath: "~/code/app",
      machine: "box",
      now: 3000,
      ...options(fx),
    });
    assert.equal(result.status, "saved");
    assert.equal(result.key, "box:~/code/app");
    const saved = JSON.parse(readFileSync(fx.configPath, "utf8"));
    assert.equal(saved["box:~/code/app"].name, "Remote");
    assert.equal(saved["box:~/code/app"].icon, result.icon);
    assert.deepEqual(saved["~/code/app"], { name: "Local" });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("svg icons are rasterized with the fallback chain and fall back to svg", async () => {
  const fx = fixture("{}");
  try {
    const source = fx.source("mark.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    const resvg = join(fx.bin, "resvg");
    writeFileSync(resvg, "#!/bin/sh\nout=\"\"\nfor last in \"$@\"; do out=\"$last\"; done\nif [ \"$out\" = \"-o\" ]; then printf 'bad' > \"-o\"; exit 0; fi\nprintf 'raster' > \"$out\"\n");
    chmodSync(resvg, 0o755);
    const rsvg = join(fx.bin, "rsvg-convert");
    writeFileSync(rsvg, "#!/bin/sh\nexit 1\n");
    chmodSync(rsvg, 0o755);
    const env = { ...process.env, PATH: `${fx.bin}:${process.env.PATH}` };
    const result = await saveChosenIcon({
      sourcePath: source,
      rootPath: "/home/me/svg",
      machine: null,
      now: 4000,
      ...options(fx),
      exec: execWith(env),
    });
    assert.equal(result.status, "saved");
    assert.match(result.icon, /\.png$/);
    assert.equal(readFileSync(join(fx.appHome, result.icon), "utf8"), "raster");
    assert.equal(existsSync(join(fx.sourceDir, "-o")), false);

    const failBin = join(fx.root, "failbin");
    mkdirSync(failBin);
    for (const name of ["rsvg-convert", "resvg"]) {
      const path = join(failBin, name);
      writeFileSync(path, "#!/bin/sh\nexit 1\n");
      chmodSync(path, 0o755);
    }
    const fallbackEnv = { ...process.env, PATH: `${failBin}:${process.env.PATH}` };
    const fallback = await saveChosenIcon({
      sourcePath: source,
      rootPath: "/home/me/svg-fallback",
      machine: null,
      now: 5000,
      ...options(fx),
      exec: execWith(fallbackEnv),
    });
    assert.equal(fallback.status, "saved");
    assert.match(fallback.icon, /\.svg$/);
    assert.match(readFileSync(join(fx.appHome, fallback.icon), "utf8"), /<svg/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
