import test from "node:test";
import assert from "node:assert/strict";
import {
  basename,
  displayPath,
  hash,
  joinPath,
  normalize,
  parentOf,
  projectRoot,
  resolveFrom,
} from "../mods/projects/paths.js";

test("normalize expands home only when a home is passed", () => {
  assert.equal(normalize("~/work/a//b/../c", "/home/me"), "/home/me/work/a/c");
  assert.equal(normalize("~", "/home/me"), "/home/me");
  assert.equal(normalize("~/x", ""), "~/x");
  assert.equal(normalize("~", ""), "~");
  assert.equal(normalize("/a/./b/../c", "/home/me"), "/a/c");
  assert.equal(normalize("C:\\Users\\me\\a\\..\\b"), "C:/Users/me/b");
});

test("path helpers do not read a home and keep remote literals", () => {
  assert.equal(basename("~/x"), "x");
  assert.equal(basename("~"), "~");
  assert.equal(basename("/home/me"), "me");
  assert.equal(parentOf("/home/me/x"), "/home/me");
  assert.equal(parentOf("/a"), "/");
  assert.equal(joinPath("/a/", "/b/c"), "/a/b/c");
  assert.equal(projectRoot("/a/repo/.git"), "/a/repo");
  assert.equal(projectRoot("/a/repo"), "/a/repo");
});

test("resolveFrom handles absolute, relative and home paths", () => {
  assert.equal(resolveFrom("/srv/repo/.git", "/a/b"), "/srv/repo/.git");
  assert.equal(resolveFrom("../.git", "/a/b"), "/a/.git");
  assert.equal(resolveFrom("~/repo/.git", "/a/b", "/home/me"), "/home/me/repo/.git");
  assert.equal(resolveFrom("", "/a/b"), null);
});

test("displayPath shortens local paths only", () => {
  assert.equal(displayPath("/home/me/work", "/home/me"), "~/work");
  assert.equal(displayPath("/home/me", "/home/me"), "~");
  assert.equal(displayPath("/tmp/x", "/home/me"), "/tmp/x");
  assert.equal(displayPath("~/work", ""), "~/work");
  assert.equal(displayPath("/home/me/work", ""), "/home/me/work");
});

test("hash is stable and non-negative", () => {
  assert.equal(hash("same"), hash("same"));
  assert.notEqual(hash("same"), hash("other"));
  assert.ok(hash("x") >= 0);
});
