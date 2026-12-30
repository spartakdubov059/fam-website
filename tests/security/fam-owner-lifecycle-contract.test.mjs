import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { triageOwnerRequest } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";
import { buildFocusedEditPatch } from "../../scripts/local-model-focused-patch.mjs";
import { buildFocusedRegression, checkFocusedRegressionBaseline, verifyRegressionBaseline } from "../../scripts/fam-focused-regression.mjs";
import { validateAgentPatch } from "../../scripts/validate-local-agent-patch.mjs";
import { evaluateOwnerPrEvidence } from "../../scripts/fam-owner-pr-evidence.mjs";

// Contract rehearsal only. No model, network, real account or database is used.
test("owner request crosses the real routing, patch, QA and owner-evidence contracts", (t) => {
  const plan = triageOwnerRequest({ scope: "FAM_CURRENT",
    request_text: "Пожалуйста, можешь добавить на страницу проекта кнопку обратной связи?" });
  assert.equal(plan.status, "task_queued");
  assert.equal(plan.plan.executor_task_key, "owner_code_request");
  const claim = validateClaimResponse({ ok: true, task: {
    id: "00000000-0000-4000-8000-000000000001", task_key: plan.plan.executor_task_key,
    event_code: "owner_request", page_area: "other", occurrences: 0, owner_template: "feedback_button",
  } });
  assert.ok(claim.prompt.includes("требуется решение владельца"));
  assert.throws(() => validateClaimResponse({ ok: true, task: {
    id: claim.id, task_key: "owner_code_request", event_code: "owner_request",
    page_area: "other", occurrences: 0, owner_template: "feedback_button", task_instruction: "extra",
  } }));

  const source = "  function label(value) {\n    return value || '';\n  }\n";
  const edit = buildFocusedEditPatch("index.html", source, "label", "value || ''", "value === 0 ? '0' : value || ''");
  assert.ok(edit);
  assert.equal(validateAgentPatch(edit.patch, { risk: "low", requires_approval: false }).requires_approval, true);
  const vectors = [{ args_json: "[0]", expected_json: '"0"' }];
  assert.equal(checkFocusedRegressionBaseline(source, "label", vectors), "distinguishes");
  const regression = buildFocusedRegression("index.html", edit.patch, "label", vectors);
  assert.match(regression.path, /^tests\/agent-generated\/fam-[a-f0-9]{20}\.test\.mjs$/);
  // Apply and execute the generated regression against an isolated synthetic
  // repository. Its assertion must fail on the baseline and pass on the patch.
  const dir = mkdtempSync(join(tmpdir(), "fam-owner-contract-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (args, input) => execFileSync("git", args, { cwd: dir, env, input, stdio: "pipe" });
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts/local-model-focused-patch.mjs"),
    readFileSync(new URL("../../scripts/local-model-focused-patch.mjs", import.meta.url)));
  writeFileSync(join(dir, "index.html"), source);
  git(["init", "-q"]); git(["add", "index.html"]);
  git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "synthetic"]);
  git(["apply", "--index"], edit.patch);
  git(["apply", "--index"], regression.diff);
  verifyRegressionBaseline(regression.path, dir);
  execFileSync(process.execPath, ["--test", regression.path], { cwd: dir, env, stdio: "pipe", timeout: 15000 });
  const candidate = source.replace("value || ''", "value === 0 ? '0' : value || ''");
  const fn = candidate.trim();
  assert.equal(runInNewContext("(" + fn + ")(0)", {}, { timeout: 500 }), "0");

  const head = "a".repeat(40), merge = "b".repeat(40), repository = "example/project";
  const task = { task_id: claim.id, pr_number: 42, head_sha: head };
  const pr = { number: 42, head: { sha: head }, base: { ref: "main", repo: { full_name: repository } },
    draft: true, merged: false };
  const evidence = { task, pr, repository, owner: "owner", reviews: [], comments: [], runs: [] };
  assert.deepEqual(evaluateOwnerPrEvidence(evidence), []);
  const decision = { user: { login: "owner" }, body: "FAM-OWNER-APPROVED " + head,
    created_at: "2026-12-17T11:00:00Z" };
  assert.deepEqual(evaluateOwnerPrEvidence({ ...evidence, comments: [decision] }), []);
  const approved = { ...evidence, pr: { ...pr, draft: false }, comments: [decision] };
  assert.deepEqual(evaluateOwnerPrEvidence(approved).map(event => event.stage), ["owner_approved"]);
  const merged = { ...approved, pr: { ...approved.pr, merged: true, merge_commit_sha: merge,
    merged_at: "2026-12-17T12:00:00Z" } };
  assert.deepEqual(evaluateOwnerPrEvidence(merged).map(event => event.stage), ["owner_approved", "merged"]);
  assert.deepEqual(evaluateOwnerPrEvidence({ ...merged, comments: [{ ...decision, user: { login: "bot" } }] }), []);
});
