import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluateOwnerPrEvidence } from "../../scripts/fam-owner-pr-evidence.mjs";
import { syncOwnerPrEvidence } from "../../scripts/fam-owner-pr-sync.mjs";

const head = "a".repeat(40), merge = "b".repeat(40);
const repository = "example/project", owner = "owner";
const task = { task_id: "00000000-0000-4000-8000-000000000001", pr_number: 42, head_sha: head };
const pr = { number: 42, head: { sha: head }, base: { ref: "main", repo: { full_name: repository } },
  draft: false, merged: true, merge_commit_sha: merge, merged_at: "2026-12-17T12:00:00Z" };
const review = { user: { login: owner }, state: "APPROVED", commit_id: head, submitted_at: "2026-12-17T11:00:00Z" };
const run = { id: 123, head_sha: merge, head_branch: "main", event: "push", status: "completed",
  conclusion: "success", path: ".github/workflows/fam-owner-staff-integration.yml" };
const safety = { ...run, id: 456, path: ".github/workflows/moderation-regression.yml" };
const publication = { ...run, id: 789, path: ".github/workflows/fam-pages-production.yml" };
const publicationJob = { run_id: 789, head_sha: merge, name: "publish", status: "completed", conclusion: "success",
  steps: [{ name: "Confirm deployed main revision on GitHub Pages", conclusion: "success" }] };
const verificationJobs = [
  { run_id: 123, head_sha: merge, name: "synthetic-owner-replay", status: "completed", conclusion: "success",
    steps: [{ name: "Проверки безопасности и маршрутизации", conclusion: "success" },
      { name: "Изолированное воспроизведение очереди", conclusion: "success" }] },
  { run_id: 456, head_sha: merge, name: "Russian content safety tests", status: "completed", conclusion: "success",
    steps: [{ name: "Run moderation tests", conclusion: "success" }] },
];
const evaluate = extra => evaluateOwnerPrEvidence({ task, pr, reviews: [review], comments: [], runs: [run, safety, publication], verificationJobs, publicationJobs: [publicationJob], owner, repository, ...extra });

test("only owner approval of the exact head and CI on the exact merge commit advance", () => {
  assert.deepEqual(evaluate({}).map(e => e.stage), ["owner_approved", "merged", "postmerge_verified"]);
  for (const extra of [
    { reviews: [{ ...review, user: { login: "bot" } }] },
    { reviews: [{ ...review, commit_id: "c".repeat(40) }] },
    { reviews: [{ ...review, submitted_at: "2026-12-17T13:00:00Z" }] },
    { pr: { ...pr, draft: true } }, { pr: { ...pr, head: { sha: "c".repeat(40) } } },
    { pr: { ...pr, base: { ref: "other", repo: { full_name: repository } } } },
    { reviews: Array(100).fill(review) },
  ]) assert.deepEqual(evaluate(extra), []);
  for (const bad of [{ head_sha: head }, { conclusion: "failure" }, { head_branch: "other" }, { event: "pull_request" }, { path: "other" }]) {
    assert.deepEqual(evaluate({ runs: [{ ...run, ...bad }, safety, publication] }).map(e => e.stage), ["owner_approved", "merged"]);
  }
  assert.deepEqual(evaluate({ runs: [run] }).map(e => e.stage), ["owner_approved", "merged"]);
  assert.deepEqual(evaluate({ runs: [safety] }).map(e => e.stage), ["owner_approved", "merged"]);
  assert.deepEqual(evaluate({ runs: [run, safety, publication, { ...safety, id: 457, conclusion: "failure" }] }).map(e => e.stage),
    ["owner_approved", "merged"]);
  for (const job of [{ ...publicationJob, name: "disabled-notice" }, { ...publicationJob, head_sha: head },
    { ...publicationJob, steps: [] }, { ...publicationJob, conclusion: "failure" }]) {
    assert.deepEqual(evaluate({ publicationJobs: [job] }).map(e => e.stage), ["owner_approved", "merged"]);
  }
  assert.deepEqual(evaluate({ runs: [run, safety] }).map(e => e.stage), ["owner_approved", "merged"]);
  assert.deepEqual(evaluate({}).at(-1), { stage: "postmerge_verified", merge_sha: merge, run_id: "123", safety_run_id: "456", publication_run_id: "789" });

});
test("successful workflow shells cannot verify skipped or unrelated checks", () => {
  for (const jobs of [[], [verificationJobs[0]], [verificationJobs[1]],
    [verificationJobs[0], { ...verificationJobs[1], head_sha: head }],
    [{ ...verificationJobs[0], steps: [{ name: "Изолированное воспроизведение очереди", conclusion: "skipped" }] }, verificationJobs[1]],
    [verificationJobs[0], { ...verificationJobs[1], steps: [{ name: "Run moderation tests", conclusion: "skipped" }] }],
    [{ ...verificationJobs[0], run_id: 999 }, verificationJobs[1]]]) {
    assert.deepEqual(evaluate({ verificationJobs: jobs }).map(e => e.stage), ["owner_approved", "merged"]);
  }
});

test("explicit rejection and conflicting decisions never count as approval", () => {
  const comment = { user: { login: owner }, body: "FAM-OWNER-REJECTED " + head, created_at: "2026-12-17T11:30:00Z" };
  assert.deepEqual(evaluate({ pr: { ...pr, merged: false }, comments: [comment] }), [{ stage: "owner_rejected", approval_kind: "owner_comment" }]);
  assert.deepEqual(evaluate({ comments: [comment] }), []);
  assert.deepEqual(evaluate({ pr: { ...pr, merged: false }, comments: [{ ...comment, created_at: review.submitted_at }] }), []);
});

test("a review of another revision cannot reject the tracked revision", () => {
  const stale = { ...review, state: "CHANGES_REQUESTED", commit_id: "c".repeat(40) };
  assert.deepEqual(evaluate({ pr: { ...pr, merged: false }, reviews: [stale] }), []);
  assert.deepEqual(evaluate({ pr: { ...pr, merged: false }, reviews: [{ ...stale, commit_id: null }] }), []);
  assert.deepEqual(evaluate({ pr: { ...pr, merged: false }, reviews: [{ ...stale, commit_id: head }] }),
    [{ stage: "owner_rejected", approval_kind: "review" }]);
});

test("a dismissed review cannot be superseded by an ambiguously timed comment", () => {
  const approval = { user: { login: owner }, body: "FAM-OWNER-APPROVED " + head,
    created_at: "2026-12-17T11:30:00Z" };
  const dismissed = { ...review, state: "DISMISSED", submitted_at: "2026-12-17T10:00:00Z" };
  assert.deepEqual(evaluate({ reviews: [dismissed], comments: [approval] }), []);
  assert.deepEqual(evaluate({ reviews: [{ ...dismissed, commit_id: null }], comments: [approval] }), []);
  assert.deepEqual(evaluate({ reviews: [{ ...dismissed, commit_id: "c".repeat(40) }], comments: [approval] })
    .map(event => event.stage), ["owner_approved", "merged", "postmerge_verified"]);
});

test("owner can reject a generated draft without making it ready", async () => {
  const draft = { ...pr, draft: true, merged: false };
  const rejection = { user: { login: owner }, body: "FAM-OWNER-REJECTED " + head,
    created_at: "2026-12-17T11:30:00Z" };
  assert.deepEqual(evaluate({ pr: draft, comments: [rejection] }),
    [{ stage: "owner_rejected", approval_kind: "owner_comment" }]);
  assert.deepEqual(evaluate({ pr: draft, comments: [] }), []);
  assert.deepEqual(evaluate({ pr: draft, comments: [{ ...rejection, user: { login: "other" } }] }), []);
  const writes = [];
  const result = await syncOwnerPrEvidence({ owner, repository,
    bridge: async body => {
      if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
      writes.push(body); return { ok: true, saved: true };
    },
    github: async path => {
      if (path === "/pulls/42") return draft;
      if (path.includes("/reviews")) return [];
      if (path.includes("/comments")) return [rejection];
      throw Error("unexpected_request");
    },
  });
  assert.deepEqual(result, { checked: 1, recorded: 1, unavailable: 0 });
  assert.equal(writes[0].stage, "owner_rejected");
});

test("closed unmerged PR is a terminal observation without invented owner approval", async () => {
  const closed = { ...pr, state: "closed", draft: true, merged: false };
  assert.deepEqual(evaluate({ pr: closed, reviews: [] }), [{ stage: "pr_closed" }]);
  assert.deepEqual(evaluate({ pr: closed }), [{ stage: "pr_closed" }]);
  assert.deepEqual(evaluate({ pr: { ...closed, head: { sha: "c".repeat(40) } }, reviews: [] }), []);
  const writes = [];
  const result = await syncOwnerPrEvidence({ owner, repository,
    bridge: async body => {
      if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
      writes.push(body); return { ok: true, saved: true };
    },
    github: async path => path === "/pulls/42" ? closed : [],
  });
  assert.deepEqual(result, { checked: 1, recorded: 1, unavailable: 0 });
  assert.equal(writes[0].stage, "pr_closed");
  assert.equal(writes[0].approval_kind, null);
});
test("sync reads exact-run jobs before reporting postmerge verification", async () => {
  for (const skipSafety of [false, true]) {
    const writes = [], requested = [];
    const result = await syncOwnerPrEvidence({ owner, repository,
      bridge: async body => {
        if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
        writes.push(body); return { ok: true, saved: true };
      },
      github: async path => {
        if (path === "/pulls/42") return pr;
        if (path.includes("/reviews?")) return [review];
        if (path.includes("/comments?")) return [];
        const workflow = path.match(/\/workflows\/([^/]+)\/runs/);
        if (workflow) return { workflow_runs: [run, safety, publication].filter(r => r.path.endsWith("/" + workflow[1])) };
        const job = path.match(/\/runs\/(\d+)\/jobs/);
        if (job) {
          const id = Number(job[1]); requested.push(id);
          const rows = [...verificationJobs, publicationJob].filter(row => row.run_id === id);
          return { jobs: skipSafety && id === 456 ? [{ ...rows[0], steps: [] }] : rows };
        }
        throw Error("unexpected_request");
      },
    });
    assert.equal(result.unavailable, 0);
    assert.deepEqual(requested.sort((a,b) => a-b), [123, 456, 789]);
    assert.deepEqual(writes.map(x => x.stage), skipSafety ? ["owner_approved", "merged"] :
      ["owner_approved", "merged", "postmerge_verified"]);
  }
});

test("sync projects fixed evidence only and preserves earlier stages if CI lookup fails", async () => {
  const writes = [];
  const result = await syncOwnerPrEvidence({
    owner, repository,
    bridge: async body => {
      if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
      writes.push(body); return { ok: true, saved: true };
    },
    github: async path => {
      if (path === "/pulls/42") return pr;
      if (path.includes("/reviews")) return [review];
      if (path.includes("/comments")) return [{ body: "private irrelevant", user: { login: "other" } }];
      throw Error("unavailable");
    },
  });
  assert.equal(result.unavailable, 1);
  assert.deepEqual(writes.map(x => x.stage), ["owner_approved", "merged"]);
  assert.doesNotMatch(JSON.stringify(writes), /private irrelevant/);
});

test("sync reports a changed or unverifiable PR instead of silently treating it as checked", async () => {
  for (const response of [null, { ...pr, number: 43 }, { ...pr, head: { sha: "invalid" } },
    { ...pr, base: { ref: "other", repo: { full_name: repository } } },
    { ...pr, base: { ref: "main", repo: { full_name: "other/project" } } }]) {
    const calls = [];
    const result = await syncOwnerPrEvidence({ owner, repository,
      bridge: async body => {
        calls.push(body);
        return { ok: true, rows: [task] };
      },
      github: async path => {
        assert.equal(path, "/pulls/42");
        return response;
      },
    });
    assert.deepEqual(result, { checked: 1, recorded: 0, unavailable: 1 });
    assert.equal(calls.length, 1);
  }
});

test("busy PRs require complete bounded decision history before recording approval", async () => {
  const other = { user: { login: "other" }, body: "irrelevant" };
  const rejection = { user: { login: owner }, body: "FAM-OWNER-REJECTED " + head,
    created_at: "2026-12-17T11:30:00Z" };
  async function runSync(pages) {
    const writes = [], requested = [];
    const result = await syncOwnerPrEvidence({ owner, repository,
      bridge: async body => {
        if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
        writes.push(body); return { ok: true, saved: true };
      },
      github: async path => {
        if (path === "/pulls/42") return { ...pr, merged: false, draft: true };
        if (path.includes("/reviews?")) return [];
        if (path.includes("/comments?")) {
          const page = Number(new URL("https://example.test" + path).searchParams.get("page"));
          requested.push(page); return pages[page - 1];
        }
        throw Error("unexpected_request");
      },
    });
    return { result, writes, requested };
  }
  const complete = await runSync([Array(100).fill(other), [rejection]]);
  assert.deepEqual(complete.requested, [1, 2]);
  assert.deepEqual(complete.writes.map(row => row.stage), ["owner_rejected"]);
  const truncated = await runSync(Array(3).fill(Array(100).fill(other)));
  assert.deepEqual(truncated.requested, [1, 2, 3]);
  assert.equal(truncated.result.unavailable, 1);
  assert.deepEqual(truncated.writes, []);
  assert.deepEqual(evaluate({ comments: Array(100).fill(other) }), []);
});

test("publication checkout is pinned to the run revision", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-pages-production.yml", import.meta.url), "utf8");
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(workflow, /ref: main(?:\s|$)/);
});

test("a changed head stops tracking without adopting or approving the new revision", async () => {
  const calls = [];
  const result = await syncOwnerPrEvidence({ owner, repository,
    bridge: async body => {
      if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
      calls.push(body); return { ok: true, saved: true };
    },
    github: async path => {
      assert.equal(path, "/pulls/42");
      return { ...pr, head: { sha: "c".repeat(40) } };
    },
  });
  assert.deepEqual(result, { checked: 1, recorded: 1, unavailable: 0 });
  assert.deepEqual(calls, [{ action: "record_owner_pr_observation", ...task,
    stage: "revision_changed", approval_kind: null, merge_sha: null,
    run_id: null, safety_run_id: null, publication_run_id: null }]);
  assert.doesNotMatch(JSON.stringify(calls), /c{40}/);
});
