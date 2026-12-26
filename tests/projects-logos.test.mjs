import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLogo } from "../mods/projects/logos.js";

const execWith = env => (command, args, options = {}) => new Promise(resolve => {
  execFile(command, args, { cwd: options.cwd, timeout: options.timeout, env }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr });
  });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "projects-logo-"));
  const repo = join(root, "repo");
  const app = join(root, "app");
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(repo, { recursive: true });
  mkdirSync(app, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(repo, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  return { root, repo, app, home, bin };
}

function fakeBin(bin, name, body) {
  const path = join(bin, name);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

test("a failed rasterizer falls back to the svg and never reports a missing png", async () => {
  const { root, repo, app, home, bin } = fixture();
  try {
    fakeBin(bin, "rsvg-convert", "#!/bin/sh\nexit 1\n");
    fakeBin(bin, "resvg", "#!/bin/sh\nexit 1\n");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const logo = await detectLogo({
      root: repo,
      machine: null,
      exec: execWith(env),
      appHome: app,
      home,
      isWindowsHost: false,
    });
    assert.match(logo, /\.svg$/);
    const file = join(app, "data", "projects-logos", logo.split("/").pop());
    assert.equal(existsSync(file), true);
    assert.match(readFileSync(file, "utf8"), /<svg/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a rasterizer that writes nothing is not trusted as png", async () => {
  const { root, repo, app, home, bin } = fixture();
  try {
    fakeBin(bin, "rsvg-convert", "#!/bin/sh\nexit 0\n");
    fakeBin(bin, "resvg", "#!/bin/sh\nexit 0\n");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const logo = await detectLogo({
      root: repo,
      machine: null,
      exec: execWith(env),
      appHome: app,
      home,
      isWindowsHost: false,
    });
    assert.match(logo, /\.svg$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a working rasterizer writes and reports the png", async () => {
  const { root, repo, app, home, bin } = fixture();
  try {
    fakeBin(bin, "rsvg-convert", "#!/bin/sh\nout=\"\"\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = \"-o\" ]; then shift; out=\"$1\"; fi\n  shift\ndone\nprintf 'pngdata' > \"$out\"\n");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const logo = await detectLogo({
      root: repo,
      machine: null,
      exec: execWith(env),
      appHome: app,
      home,
      isWindowsHost: false,
    });
    assert.match(logo, /\.png$/);
    const file = join(app, "data", "projects-logos", logo.split("/").pop());
    assert.equal(existsSync(file), true);
    assert.equal(readFileSync(file, "utf8"), "pngdata");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resvg runs after a failing rsvg-convert and writes to the destination argument", async () => {
  const { root, repo, app, home, bin } = fixture();
  try {
    fakeBin(bin, "rsvg-convert", "#!/bin/sh\nexit 1\n");
    fakeBin(bin, "resvg", "#!/bin/sh\nout=\"\"\nfor last in \"$@\"; do out=\"$last\"; done\nif [ \"$out\" = \"-o\" ]; then printf 'bad' > \"-o\"; exit 0; fi\nprintf 'resvgdata' > \"$out\"\n");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const logo = await detectLogo({
      root: repo,
      machine: null,
      exec: execWith(env),
      appHome: app,
      home,
      isWindowsHost: false,
    });
    assert.match(logo, /\.png$/);
    const file = join(app, "data", "projects-logos", logo.split("/").pop());
    assert.equal(existsSync(file), true);
    assert.equal(readFileSync(file, "utf8"), "resvgdata");
    assert.equal(existsSync(join(repo, "-o")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unreachable remote rejects and a remote svg falls back to svg bytes", async () => {
  await assert.rejects(() => detectLogo({
    root: "/srv/repo",
    machine: "box",
    exec: async () => { throw new Error("offline"); },
    appHome: "/tmp/app",
    home: "/home/me",
    isWindowsHost: false,
  }), /offline/);
  let written = null;
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "sh" && args[0] === "-c" && calls.length === 1) {
      return { code: 0, stdout: "svg\nPHN2Zz4=", stderr: "" };
    }
    if (command === "sh" && args[0] === "-c") return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const logo = await detectLogo({
    root: "/srv/repo",
    machine: "box",
    exec,
    readTextFile: async () => null,
    writeTextFile: async (path, text) => { written = { path, text }; return null; },
    appHome: "/tmp/app",
    home: "/home/me",
    isWindowsHost: false,
  });
  assert.match(logo, /\.svg$/);
  assert.equal(written.text, "PHN2Zz4=");
  assert.equal(calls[0].options.on, "box");
  const failedWrite = await detectLogo({
    root: "/srv/repo",
    machine: "box",
    exec: async (command, args) => {
      if (command === "sh" && args[0] === "-c" && args[2] === "sh" && args[3] === "/srv/repo") {
        return { code: 0, stdout: "png\nUE5H", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "decode failed" };
    },
    readTextFile: async () => null,
    writeTextFile: async () => null,
    appHome: "/tmp/app",
    home: "/home/me",
    isWindowsHost: false,
  });
  assert.equal(failedWrite, null);
});
