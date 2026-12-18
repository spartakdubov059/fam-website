import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkBridgeRoles } from "../../scripts/fam-qa-role-preflight.mjs";

const workerToken = "synthetic-worker-token";
const qaToken = "synthetic-qa-token";
const queue = { queued: 0, claimed: 0, in_progress: 0, failed_last_24h: 0,
  expired_leases: 0, oldest_queued_minutes: 0 };
test("checks only read-only health and verifies distinct roles", async () => {
  const calls = [];
  assert.equal(await checkBridgeRoles({ workerToken, qaToken, fetchImpl: async (url, options) => {
    calls.push(options.headers["x-fam-agent-token"]);
    assert.equal(new URL(url).hostname, "tfacqpljrvfpcrhdovbu.supabase.co");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { action: "health" });
    return calls.length === 1 ? Response.json({ ok: true, queue }) :
      Response.json({ ok: false, error_code: "role_not_authorized" }, { status: 403 });
  } }), true);
  assert.deepEqual(calls, [workerToken, qaToken]);
});
test("fails closed on missing, equal, stale or invalid credentials", async () => {
  for (const pair of [{ workerToken }, { workerToken, qaToken: workerToken }]) {
    await assert.rejects(checkBridgeRoles({ ...pair, fetchImpl: () => { throw Error("unexpected request"); } }),
      /role_secrets_missing_or_not_distinct/);
  }
  for (const second of [Response.json({ ok: true, queue }), Response.json({ error_code: "unauthorized" }, { status: 401 }),
    Response.json({ ok: false, error_code: "other" }, { status: 403 })]) {
    let calls = 0;
    await assert.rejects(checkBridgeRoles({ workerToken, qaToken,
      fetchImpl: async () => ++calls === 1 ? Response.json({ ok: true, queue }) : second }),
      /qa_role_separation_unverified/);
  }
  await assert.rejects(checkBridgeRoles({ workerToken, qaToken,
    fetchImpl: async () => Response.json({ ok: true, queue: { queued: 0 } }) }));
});
test("live workflow is restricted to manual main runs", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-qa-role-preflight.yml", import.meta.url), "utf8");
  assert.match(workflow, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.equal((workflow.match(/secrets\.FAM_AGENT_QA_TOKEN/g) || []).length, 1);
  assert.doesNotMatch(workflow, /pull_request_target|write-all/);
});
