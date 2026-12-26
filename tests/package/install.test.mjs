import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const run = (script, app) => spawnSync("sh", [join(repo, script)], { env: { PATH: process.env.PATH, HOME: app, HERDR_APP_HOME: app }, encoding: "utf8" });

function withApp(check) {
  const app = mkdtempSync(join(tmpdir(), "herdr app-"));
  try {
    check(app);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

test("installs twice and uninstalls without leftovers", () => withApp(app => {
  assert.equal(run("install.sh", app).status, 0);
  assert.equal(run("install.sh", app).status, 0);
  assert.deepEqual(readdirSync(join(app, "mods")).sort(), ["git-graph", "projects", "worktree-close"]);
  assert.ok(lstatSync(join(app, "mods/git-graph")).isSymbolicLink());
  assert.ok(existsSync(join(app, "layouts/git-graph.json")));
  assert.equal(run("uninstall.sh", app).status, 0);
  assert.deepEqual([...readdirSync(join(app, "mods")), ...readdirSync(join(app, "layouts"))], []);
}));

test("changes nothing when a mod with the same name exists", () => withApp(app => {
  mkdirSync(join(app, "mods/projects"), { recursive: true });
  writeFileSync(join(app, "mods/projects/main.js"), "mine");
  const result = run("install.sh", app);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Nothing was changed/);
  assert.deepEqual(readdirSync(join(app, "mods")), ["projects"]);
  assert.equal(run("uninstall.sh", app).status, 0);
  assert.equal(readFileSync(join(app, "mods/projects/main.js"), "utf8"), "mine");
}));

test("keeps a layout the user changed", () => withApp(app => {
  run("install.sh", app);
  writeFileSync(join(app, "layouts/git-graph.json"), "{}");
  run("install.sh", app);
  run("uninstall.sh", app);
  assert.equal(readFileSync(join(app, "layouts/git-graph.json"), "utf8"), "{}");
}));

test("stops when Herdr was never opened", () => withApp(app => {
  const result = run("install.sh", join(app, "missing"));
  assert.equal(result.status, 1);
  assert.equal(existsSync(join(app, "missing")), false);
}));

test("the shipped layout leaves both options off", () => {
  const layout = readFileSync(join(repo, "layouts/git-graph.json"), "utf8");
  assert.match(layout, /"tidyWorktrees": false/);
  assert.match(layout, /"skipPermissions": false/);
  assert.doesNotMatch(layout, /accounts/);
});
