import test from "node:test";
import assert from "node:assert/strict";
import { reviewLegalPatch } from "../../scripts/fam-legal-patch-review.mjs";

const evidence = { revision: "a".repeat(40), tree: "b".repeat(40), taskKey: "audit_accessibility" };

test("actual candidate paths trigger advisory risks without legal approval", () => {
  const result = reviewLegalPatch({ ...evidence, paths: [
    "supabase/migrations/example.sql", "js/student-profile.js", "js/moderation.js",
  ] });
  assert.equal(result.candidate_tree, evidence.tree);
  assert.equal(result.revision, evidence.revision);
  assert.deepEqual(result.risk_categories, ["content_moderation", "database_change", "student_data_handling"]);
  assert.equal(result.human_review_required, true);
  assert.equal(result.release_authority, false);
  assert.equal(result.source_verification, "not_performed");
  assert.equal(JSON.stringify(result).includes("student-profile.js"), false);
});

test("no path signal is not legal approval and invalid evidence fails closed", () => {
  const result = reviewLegalPatch({ ...evidence, paths: ["css/layout.css"] });
  assert.equal(result.status, "no_trigger_detected_not_legal_approval");
  assert.equal(result.release_authority, false);
  for (const input of [
    { ...evidence, tree: "main", paths: ["index.html"] },
    { ...evidence, paths: [] },
    { ...evidence, paths: ["../private"] },
    { ...evidence, paths: ["bad\nname"] },
    { ...evidence, revision: "main", paths: ["index.html"] },
  ]) assert.throws(() => reviewLegalPatch(input));
});

test("candidate review retains the original task risks even for a neutral path", () => {
  const result = reviewLegalPatch({ ...evidence, taskKey: "owner_code_request", paths: ["css/layout.css"] });
  assert.equal(result.human_review_required, true);
  assert.equal(result.release_authority, false);
  assert.ok(result.risk_categories.includes("student_data_handling"));
  for (const taskKey of [undefined, "unknown", ""]) {
    assert.throws(() => reviewLegalPatch({ ...evidence, taskKey, paths: ["css/layout.css"] }));
  }
});

test("large candidate review scans the entire bounded path list", () => {
  const paths = Array.from({length: 330}, (_, i) => "docs/note-" + i + ".md");
  paths[329] = "supabase/migrations/example.sql";
  const result = reviewLegalPatch({ ...evidence, paths });
  assert.ok(result.risk_categories.includes("database_change"));
  assert.equal(result.release_authority, false);
  assert.throws(() => reviewLegalPatch({ ...evidence, paths: Array(501).fill("index.html") }));
});
