import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { reviewPatchPaths } from "../../scripts/fam-legal-patch-review.mjs";

const REVISION = "a".repeat(40);
const COMMON = { scope: "FAM_CURRENT", branch: "codex/legal-patch-test", revision: REVISION };

test("post-patch screen classifies only paths and stays advisory", () => {
  const assessment = reviewPatchPaths({
    ...COMMON,
    changedFiles: ["supabase/functions/student-profile-moderate.ts", "tests/security/moderation.test.mjs"],
  });
  assert.equal(assessment.status, "advisory_review_pending");
  assert.equal(assessment.human_review_required, true);
  assert.deepEqual(assessment.risk_categories, ["content_moderation", "student_data_handling"]);
  assert.equal(assessment.evidence.changed_file_count, 2);
  assert.equal(assessment.source_verification.status, "not_performed");
  assert.equal(assessment.legal_opinion, false);
  assert.equal(assessment.release_authority, false);
  assert.equal(assessment.independent_review, "pending_human_review");
  assert.doesNotMatch(JSON.stringify(assessment), /student-profile-moderate/);
});

test("ordinary documentation changes do not claim legal approval", () => {
  const assessment = reviewPatchPaths({ ...COMMON, changedFiles: ["docs/technical-note.md"] });
  assert.equal(assessment.status, "no_trigger_detected_not_legal_approval");
  assert.equal(assessment.human_review_required, false);
  assert.equal(assessment.legal_opinion, false);
  assert.equal(assessment.release_authority, false);
});

test("invalid or incomplete evidence fails closed", () => {
  for (const changedFiles of [[], Array(201).fill("index.html")]) {
    assert.throws(() => reviewPatchPaths({ ...COMMON, changedFiles }), /bounded, non-empty/);
  }
  assert.throws(() => reviewPatchPaths({ ...COMMON, branch: "../main", changedFiles: ["index.html"] }), /safe branch ref/);
  assert.throws(() => reviewPatchPaths({ ...COMMON, revision: "main", changedFiles: ["index.html"] }), /exact 40-character revision/);
  assert.throws(() => reviewPatchPaths({ ...COMMON, changedFiles: ["../secret"] }), /Invalid changed-file evidence/);
});

test("Qwen PR preparation screens the staged paths before creation without passing its GitHub token", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const screening = workflow.indexOf("env -u GH_TOKEN node scripts/fam-legal-patch-review.mjs");
  const createPr = workflow.indexOf("gh pr create");
  assert.ok(screening >= 0 && createPr > screening);
  assert.match(workflow.slice(screening, createPr), /\$\{paths\[@\]\}/);
  assert.match(workflow.slice(screening, createPr), /Юрист \(проверка путей после patch\)/);
  assert.match(workflow.slice(screening, createPr), /юридического заключения и разрешения на выпуск нет/);
});
