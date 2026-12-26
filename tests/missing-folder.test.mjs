import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./helpers/herdr.mjs";

const { default: GitGraph } = await import("../mods/git-graph/main.js");
const herdr = globalThis.herdrStub;

async function sample(run) {
  herdr.reset();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "missing-folder-")));
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd: join(root, cwd), env, stdio: "pipe" });
  const commit = name => {
    writeFileSync(join(root, "repo", name), name);
    git("repo", "add", name);
    git("repo", "commit", "-qm", name);
  };
  const exec = herdr.exec;
  herdr.exec = async (command, args, options = {}) => {
    if (options.cwd && !existsSync(options.cwd)) throw Error("No such file or directory");
    return exec(command, args, options);
  };
  try {
    git("", "init", "-qb", "main", "repo");
    commit("one");
    git("repo", "worktree", "add", "-q", "-b", "task", "../worktrees/task");
    mkdirSync(join(root, "plain"));
    herdr.checking = () => true;
    const cx = { notify() {}, spawn() {} };
    const view = new GitGraph();
    view.init(null, cx);
    herdr.checking = () => false;
    view.rebuildLayout = async () => {};
    view.loadGithub = () => {};
    const check = async folder => {
      view.targetKey = `|${folder}`;
      await view.runCheck(folder, null, false, cx);
    };
    await run({ view, check, git, commit, at: name => join(root, name) });
  } finally {
    rmSync(root, { recursive: true, force: true });
    herdr.reset();
  }
}

const inTabs = folders => {
  herdr.spaces = () => [{ id: "s", active: true, machine: null, folder: "", tabs: folders.map((_, id) => ({ id })) }];
  herdr.panes = () => folders.map((cwd, tab) => ({ cwd, tab, focused: tab === 0 }));
};

test("a session in a removed worktree keeps following its repository", () => sample(async ({ view, check, git, commit, at }) => {
  const task = at("worktrees/task");
  inTabs([task]);
  await check(task);
  assert.equal(view.repoRoot, task);
  git("repo", "worktree", "remove", task);
  commit("two");
  await check(task);
  assert.equal(view.repoRoot, at("repo"));
  assert.deepEqual(view.historyCommits.map(item => item.subject), ["two", "one"]);
  assert.equal(view.staleLabel(Date.now() + 60000), null);
  commit("three");
  await check(task);
  assert.equal(view.historyCommits[0].subject, "three");
}));

test("a removed folder never seen before uses the repository of another tab", () => sample(async ({ view, check, at }) => {
  inTabs([at("gone"), at("plain"), at("repo")]);
  await check(at("gone"));
  assert.equal(view.repoRoot, at("repo"));
}));

test("a folder that exists without a repository never shows another one", () => sample(async ({ view, check, at }) => {
  inTabs([at("plain"), at("repo")]);
  await check(at("plain"));
  assert.equal(view.repoRoot, null);
  assert.equal(view.notGitRepo, true);
}));

test("says since when it is not updated if git cannot be read, and stops when it can", () => sample(async ({ view, check, at }) => {
  await check(at("repo"));
  const seen = new Date(view.checkedAt);
  const time = [seen.getHours(), seen.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
  const exec = herdr.exec;
  herdr.exec = async () => { throw Error("broken"); };
  await check(at("repo"));
  assert.equal(view.historyCommits.length, 1);
  assert.equal(view.staleLabel(view.checkedAt + 1000), null);
  assert.match(view.staleLabel(view.checkedAt + 60000), new RegExp(`^Not updated since .*${time}$`));
  herdr.exec = exec;
  await check(at("repo"));
  assert.equal(view.staleLabel(view.checkedAt + 60000), null);
}));

test("a git command that never answers does not freeze the graph", () => sample(async ({ view, check, commit, at }) => {
  const jobs = [];
  const cx = { notify() {}, spawn: run => jobs.push(run(cx)) };
  await check(at("repo"));
  commit("two");
  const exec = herdr.exec;
  let answer;
  herdr.exec = () => new Promise(resolve => { answer = () => resolve({ code: 1, stdout: "", stderr: "" }); });
  view.scheduleCheck(at("repo"), null, false, cx);
  view.releaseStuck(cx, view.checkStartedAt + 60000);
  assert.equal(view.checkingRepo, true);
  view.releaseStuck(cx, view.checkStartedAt + 121000);
  assert.equal(view.checkingRepo, false);
  assert.match(view.staleLabel(view.checkedAt + 121000), /^Not updated since /);
  herdr.exec = exec;
  view.scheduleCheck(at("repo"), null, false, cx);
  answer();
  await jobs[1];
  assert.equal(view.historyCommits[0].subject, "two");
  assert.equal(view.staleLabel(view.checkedAt + 121000), null);
}));

test("loading more commits never blocks updates for good", () => sample(async ({ view, check, at }) => {
  const cx = { notify() {}, spawn: run => run(cx) };
  await check(at("repo"));
  view.hasMore = true;
  herdr.exec = () => new Promise(() => {});
  view.loadMore(cx);
  assert.equal(view.loadingMore, true);
  view.releaseStuck(cx, view.moreStartedAt + 121000);
  assert.equal(view.loadingMore, false);
}));
