import test from "node:test";
import assert from "node:assert/strict";
import { inspectStagedChanges } from "../../scripts/fam-verify-proposed-tests.mjs";
const hash = "a".repeat(40);
const change = (path, status = "A", mode = "100644") =>
  `:000000 ${mode} ${"0".repeat(40)} ${hash} ${status}\0${path}\0`;

test("new regression tests are included with new behavior", () => {
  assert.deepEqual(inspectStagedChanges(change("index.html") + change("tests/ui/example.test.mjs")),
    ["tests/ui/example.test.mjs"]);
  assert.throws(() => inspectStagedChanges(change("js/example.js")), /behavior_requires/);
  assert.deepEqual(inspectStagedChanges(change("index.html"), { timeAgoValidated: true }), []);
  assert.throws(() => inspectStagedChanges(change("js/example.js"), { timeAgoValidated: true }), /behavior_requires/);
  assert.throws(() => inspectStagedChanges(change("index.html") + change("tests/security/example.test.mjs")), /behavior_requires/);
});

test("deletions, symlinks, executable files and malformed diffs fail closed", () => {
  for (const raw of ["", change("tests/example.test.mjs", "D"), change("tests/link.test.mjs", "A", "120000"),
    change("tests/example.test.mjs", "A", "100755"), change("../escape"), "bad\0path\0"]) {
    assert.throws(() => inspectStagedChanges(raw));
  }
  assert.deepEqual(inspectStagedChanges(change("css/style.css")), []);
});
