import test from "node:test";
import assert from "node:assert/strict";
import { acceptOwnerRequest, advanceOwnerRequest } from "../../scripts/fam-owner-preview-policy.mjs";

const allow = () => true; // synthetic only; never use as a runtime verifier
const a = { id: "winter", revision: "a".repeat(40), artifactDigest: "1".repeat(64) };
const b = { id: "festive", revision: "b".repeat(40), artifactDigest: "2".repeat(64) };
const start = () => acceptOwnerRequest({ id: "new-year", scope: "FAM_CURRENT" }, allow);
const step = (s, action, candidate, verifier = allow, round = s.round) =>
  advanceOwnerRequest(s, { requestId: s.id, round, action, candidate }, verifier);
const ready = () => step(step(step(start(), "submit_variant", a), "submit_variant", b), "present");

test("owner acceptance requires trusted synchronous verification", () => {
  for (const verifier of [undefined, () => false, async () => true, () => ({ approved: true })])
    assert.throws(() => acceptOwnerRequest({ id: "new-year", scope: "FAM_CURRENT" }, verifier));
  assert.throws(() => acceptOwnerRequest({ id: "new-year", scope: "OTHER" }, allow));
});
test("returned request snapshots are immutable, including nested candidate evidence", () => {
  const accepted = start();
  assert.ok(Object.isFrozen(accepted));
  assert.ok(Object.isFrozen(accepted.variants));
  assert.throws(() => { accepted.status = "permission_recorded_not_deployed"; }, TypeError);

  const submitted = step(accepted, "submit_variant", a);
  assert.ok(Object.isFrozen(submitted.variants[0]));
  assert.throws(() => { submitted.variants.push(b); }, TypeError);
  assert.throws(() => { submitted.variants[0].artifactDigest = b.artifactDigest; }, TypeError);
  assert.equal(submitted.variants[0].artifactDigest, a.artifactDigest);

  const selected = step(ready(), "select", a);
  assert.ok(Object.isFrozen(selected.selected));
  assert.throws(() => { selected.selected.revision = b.revision; }, TypeError);
});
test("two distinct independently verified variants required", () => {
  const s = step(start(), "submit_variant", a, e => e.role === "QA" && e.artifactDigest === a.artifactDigest);
  assert.throws(() => step(s, "present"));
  assert.throws(() => step(s, "submit_variant", { ...a, id: "copy" }));
  assert.throws(() => step(s, "submit_variant", b, () => false));
  assert.equal(ready().status, "awaiting_choice");
});
test("selection does not authorize release; separate exact owner permission required", () => {
  const s = ready();
  assert.throws(() => step(s, "authorize_release", a));
  assert.throws(() => step(s, "select", { ...a, revision: b.revision }));
  const selected = step(s, "select", a, e => e.role === "OWNER");
  assert.equal(selected.status, "awaiting_release_permission");
  assert.throws(() => step(selected, "authorize_release", b));
  assert.throws(() => step(selected, "authorize_release", { ...a, artifactDigest: b.artifactDigest }));
  assert.throws(() => step(selected, "authorize_release", a, () => false));
  const result = step(selected, "authorize_release", a, e => e.action === "authorize_release" && e.role === "OWNER");
  assert.equal(result.status, "permission_recorded_not_deployed");
  assert.throws(() => step(result, "authorize_release", a));
});
test("revision requests invalidate old choices, evidence and round", () => {
  const selected = step(ready(), "select", a);
  const revised = step(selected, "revise");
  assert.equal(revised.round, 2);
  assert.deepEqual(revised.variants, []);
  assert.equal(revised.selected, null);
  assert.throws(() => step(revised, "authorize_release", a, allow, 1));
  assert.throws(() => step(revised, "select", a));
});
test("reject is terminal and does not grant release", () => {
  const s = step(ready(), "reject");
  assert.equal(s.status, "rejected");
  assert.throws(() => step(s, "select", a));
  assert.throws(() => step(s, "authorize_release", a));
});
test("rounds bounded and wrong roles, malformed or unsupported actions rejected", () => {
  const s = ready();
  assert.throws(() => step(s, "select", a, e => e.role === "QA"));
  assert.throws(() => step(s, "deploy", a));
  assert.throws(() => step(start(), "submit_variant", { ...a, revision: "main" }));
  let next = step(s, "revise");
  for (let round = 2; round <= 3; round++) {
    next = step(step(step(next, "submit_variant", a), "submit_variant", b), "present");
    if (round === 2) next = step(next, "revise");
  }
  assert.throws(() => step(next, "revise"));
});
