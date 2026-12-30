import test from "node:test";
import assert from "node:assert/strict";
import { processOwnerTriage } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";

const row = id => ({ request_id: id, lease_token: "lease-" + id,
  scope: "FAM_CURRENT", request_text: "Провести аудит доступности интерфейса" });

test("all claimed requests start before any slow finish returns", async () => {
  const started = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const resultPromise = processOwnerTriage(async (name, body) => {
    if (name === "claim_fam_owner_request_triage") {
      assert.equal(body.p_limit, 3);
      return ["a","b","c"].map(row);
    }
    assert.equal(name, "finish_fam_owner_request_triage");
    started.push(body.p_request_id);
    if (started.length === 3) release();
    await gate;
    return true;
  });
  let timeout;
  const deadline = new Promise((_, reject) => { timeout = setTimeout(() => reject(Error("batch_did_not_start")), 1000); });
  try {
    const result = await Promise.race([resultPromise, deadline]);
    assert.deepEqual(started.sort(), ["a","b","c"]);
    assert.equal(result.claimed, 3);
    assert.equal(result.unsaved, 0);
    assert.equal(result.plans + result.dispatched + result.clarification, 3);
  } finally { clearTimeout(timeout); release(); }
});

test("duplicate claim identifiers are not executed", async () => {
  let finishes = 0;
  const result = await processOwnerTriage(async name => {
    if (name === "claim_fam_owner_request_triage") return [row("a"), row("a"), row("b")];
    finishes++;
    return true;
  });
  assert.equal(finishes, 1);
  assert.equal(result.unsaved, 2);
  assert.equal(result.claimed, 3);
});

test("one failed finish does not erase other committed outcomes", async () => {
  const result = await processOwnerTriage(async (name, body) => {
    if (name === "claim_fam_owner_request_triage") return ["a","b"].map(row);
    if (body.p_request_id === "a") throw Error("synthetic_failure");
    return true;
  });
  assert.equal(result.unsaved, 1);
  assert.equal(result.plans + result.dispatched + result.clarification, 1);
});
