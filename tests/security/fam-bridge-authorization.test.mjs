import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { authorizeBridgeAction, bridgeActionAuthority } from "../../supabase/functions/_shared/fam-bridge-authorization.mjs";

const none = { workerAuthenticated: false, qaAuthenticated: false, governanceAuthenticated: false,
  distinctQaToken: false, distinctGovernanceToken: false };

test("worker and QA cannot record owner decisions or read governance observations", () => {
  for (const action of ["owner_pr_observations", "record_owner_pr_observation"]) {
    assert.equal(bridgeActionAuthority({ action }), "governance");
    assert.equal(authorizeBridgeAction({ action }, { ...none, workerAuthenticated: true, qaAuthenticated: true, distinctQaToken: true }), false);
    assert.equal(authorizeBridgeAction({ action }, { ...none, governanceAuthenticated: true }), false);
    assert.equal(authorizeBridgeAction({ action }, { ...none, governanceAuthenticated: true, distinctGovernanceToken: true }), true);
  }
});

test("governance cannot perform worker or QA actions", () => {
  const gov = { ...none, governanceAuthenticated: true, distinctGovernanceToken: true };
  for (const body of [{ action: "claim" }, { action: "retry_qa" }, { action: "advance", stage: "qa_passed" },
    { action: "advance", stage: "pr_created" }]) assert.equal(authorizeBridgeAction(body, gov), false);
  assert.equal(authorizeBridgeAction({ action: "advance", stage: "qa_passed" }, { ...none, qaAuthenticated: true, distinctQaToken: true }), true);
  assert.equal(authorizeBridgeAction({ action: "claim" }, { ...none, workerAuthenticated: true }), true);
});

test("moderation workflow executes candidate tests in the isolated runner", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/moderation-regression.yml", import.meta.url), "utf8");
  assert.match(workflow, /run: node scripts\/fam-run-isolated-tests\.mjs tests\/moderation\/\*\.test\.mjs tests\/security\/\*\.test\.mjs/);
  assert.doesNotMatch(workflow, /run: node --test tests\/(?:moderation|security)/);
});
