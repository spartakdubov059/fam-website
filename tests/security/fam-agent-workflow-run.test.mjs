import test from "node:test";
import assert from "node:assert/strict";
import { findNewDispatchedRun } from "../../scripts/find-fam-agent-workflow-run.mjs";

const HEAD_SHA = "a".repeat(40);
const BRANCH = "codex/fam-run-46000000000";
const run = (databaseId, overrides = {}) => ({
  databaseId,
  headSha: HEAD_SHA,
  headBranch: BRANCH,
  event: "workflow_dispatch",
  ...overrides,
});

test("workflow lookup ignores a prior successful run with the same branch and SHA", () => {
  const runs = [
    run(110),
    run(109, { event: "push" }),
    run(108, { headSha: "b".repeat(40) }),
  ];

  assert.equal(findNewDispatchedRun(runs, {
    afterRunId: 110,
    headSha: HEAD_SHA,
    headBranch: BRANCH,
  }), null);
});

test("workflow lookup accepts only a new dispatch for the captured branch and SHA", () => {
  const runs = [
    run(111),
    run(112, { headBranch: "codex/fam-run-46000000001" }),
    run(113, { event: "push" }),
    run(114, { headSha: "b".repeat(40) }),
    run(110),
  ];

  assert.equal(findNewDispatchedRun(runs, {
    afterRunId: 110,
    headSha: HEAD_SHA,
    headBranch: BRANCH,
  }), 111);
});

test("workflow lookup selects the newest matching run created after dispatch", () => {
  assert.equal(findNewDispatchedRun([run(115), run(111)], {
    afterRunId: 110,
    headSha: HEAD_SHA,
    headBranch: BRANCH,
  }), 115);
});

test("workflow lookup rejects malformed dispatch evidence", () => {
  assert.throws(() => findNewDispatchedRun([run(111)], {
    afterRunId: -1,
    headSha: HEAD_SHA,
    headBranch: BRANCH,
  }), /Invalid workflow-run lookup input/);
  assert.throws(() => findNewDispatchedRun([run(111)], {
    afterRunId: 110,
    headSha: HEAD_SHA,
    headBranch: "main",
  }), /Invalid workflow-run lookup input/);
});
