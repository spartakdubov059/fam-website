import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(new URL(
  "../../supabase/migrations/20261123001553_fam_qwen_lease_and_lifecycle.sql",
  import.meta.url,
), "utf8");
const qaFailureMigration = readFileSync(new URL(
  "../../supabase/migrations/20261202202641_fam_qwen_qa_failure_stage.sql",
  import.meta.url,
), "utf8");
const finishResultAuditMigration = readFileSync(new URL(
  "../../supabase/migrations/20261204133000_fam_qwen_finish_result_code_audit.sql",
  import.meta.url,
), "utf8");
const runFenceMigration = readFileSync(new URL(
  "../../supabase/migrations/20261203123000_fam_qwen_run_scoped_worker_fence.sql",
  import.meta.url,
), "utf8");
const workflow = readFileSync(new URL(
  "../../.github/workflows/fam-codex-developer.yml",
  import.meta.url,
), "utf8");
const governanceWorkflow = readFileSync(new URL(
  "../../.github/workflows/fam-agent-governance.yml",
  import.meta.url,
), "utf8");
const coderBridge = readFileSync(new URL(
  "../../supabase/functions/fam-agent-coder-bridge/index.ts",
  import.meta.url,
), "utf8");
const unifiedPipelineDoc = readFileSync(new URL(
  "../../docs/FAM_AGENT_UNIFIED_PIPELINE.md",
  import.meta.url,
), "utf8");

test("Supabase opaque secret keys use apikey and only legacy JWT keys use Authorization", () => {
  const headers = coderBridge.match(/function adminHeaders\(\): Record<string, string> \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(headers);
  assert.match(headers, /apikey:\s*SUPABASE_SECRET_KEY/);
  assert.match(headers, /if \(LEGACY_SECRET_IS_JWT\) headers\.Authorization = "Bearer " \+ SUPABASE_SECRET_KEY/);
  assert.equal((headers.match(/headers\.Authorization/g) ?? []).length, 1);
});

test("finish audit stores only the fixed result code, never task or model text", () => {
  const eventInsert = finishResultAuditMigration.match(/v_new text := \$new\$([\s\S]*?)\$new\$/)?.[1] ?? "";
  assert.ok(eventInsert);
  assert.match(eventInsert, /jsonb_build_object\('result_code',p_result_code\)/);
  assert.match(finishResultAuditMigration, /manual review required/);
  assert.doesNotMatch(eventInsert, /task_instruction|task_description|prompt|model_output/i);
});

test("governance SQL fixture applies the Qwen result audit before lifecycle assertions", () => {
  assert.match(governanceWorkflow, /supabase\/migrations\/\*fam_qwen_finish_result_code_audit\.sql/);
  const migrationStep = governanceWorkflow.match(
    /name: Применить миграции и испытать очередь на синтетических данных[\s\S]*?run: \|([\s\S]*?)(?=\n      - name:)/,
  )?.[1] ?? "";
  assert.ok(migrationStep);
  const migrationIndex = migrationStep.indexOf("20261204133000_fam_qwen_finish_result_code_audit.sql");
  const assertionIndex = migrationStep.indexOf("tests/sql/qwen-lifecycle-qa-failure-assert.sql");
  assert.ok(migrationIndex >= 0 && assertionIndex > migrationIndex);
});

test("lease heartbeat is short, owner-bound, and cannot revive expired leases", () => {
  assert.match(migration, /least\(greatest\(coalesce\(p_lease_seconds,1800\),300\),1800\)/);
  assert.match(migration, /t\.claimed_by = p_worker_id/);
  assert.match(migration, /t\.lease_expires_at > pg_catalog\.now\(\)/);
  assert.match(workflow, /while sleep 300; do/);
  assert.match(workflow, /Qwen lease heartbeat failed; stopping model work/);
  assert.match(workflow, /timeout-minutes: 165/);
});

test("pipeline documentation matches the implemented lease and heartbeat intervals", () => {
  assert.match(coderBridge, /p_lease_seconds: 7200/);
  assert.match(coderBridge, /p_lease_seconds: 1800/);
  assert.match(workflow, /while sleep 300; do/);
  assert.match(unifiedPipelineDoc, /аренду до 7200 секунд; при старте аренда становится 1800 секунд/);
  assert.match(unifiedPipelineDoc, /heartbeat сразу, затем каждые 300 секунд; каждый успешный heartbeat продлевает аренду на 1800 секунд/);
  assert.doesNotMatch(unifiedPipelineDoc, /30-минутная аренда обновляется heartbeat каждые 15 минут/);
});

test("each Qwen run gets a fencing identity that changes on retry", () => {
  assert.match(runFenceMigration, /fam-agent-qwen-coder-v1-\[0-9\]\{1,20\}-\[1-9\]\[0-9\]\{0,8\}/);
  assert.match(runFenceMigration, /heartbeat_fam_agent_coder_task/);
  assert.match(runFenceMigration, /finish_fam_agent_coder_task/);
  assert.match(workflow, /FAM_QWEN_WORKER_ID: fam-agent-qwen-coder-v1-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(workflow, /fam_worker_id: \$\{\{ steps\.coder-queue\.outputs\.worker_id \}\}/);
  assert.match(workflow, /FAM_QWEN_WORKER_ID: \$\{\{ needs\.generate\.outputs\.fam_worker_id \}\}/);
  const controllerLaunch = workflow.match(/env -i[\s\S]*?node scripts\/run-local-coder\.mjs/)?.[0] ?? "";
  assert.ok(controllerLaunch);
  assert.doesNotMatch(controllerLaunch, /FAM_QWEN_WORKER_ID/);
});

test("model generation and QA do not mark an issue with a patch completed", () => {
  assert.match(migration, /when 'model_generated' then[\s\S]*?v_summary := 'Модель подготовила предложение/);
  assert.match(migration, /when 'qa_passed' then[\s\S]*?v_summary := 'Независимая QA прошла/);
  assert.match(migration, /when 'pr_created' then[\s\S]*?v_summary := 'PR создан после независимой QA/);
  const modelStage = migration.match(/when 'model_generated' then([\s\S]*?)(?=when 'qa_passed')/)?.[1] ?? "";
  const qaStage = migration.match(/when 'qa_passed' then([\s\S]*?)(?=when 'pr_created')/)?.[1] ?? "";
  const prStage = migration.match(/when 'pr_created' then([\s\S]*?)(?=when 'qa_failed')/)?.[1] ?? "";
  assert.ok(modelStage && qaStage && prStage);
  assert.doesNotMatch(modelStage + qaStage + prStage, /v_status := 'completed'/);
  assert.match(migration, /when p_stage in \('model_generated','qa_passed'\) then[\s\S]*?make_interval\(secs => 7200\)/);
});

test("QA failure accepts both pre-QA and already-recorded QA states", () => {
  const failureStage = qaFailureMigration.match(/when 'qa_failed' then([\s\S]*?)(?=when 'model_no_patch')/)?.[1] ?? "";
  assert.match(failureStage, /v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена\.'/);
  assert.match(qaFailureMigration, /p_stage = 'qa_failed' and t\.result_summary = 'Независимая QA прошла; PR ещё не создан\.'/);
  assert.match(qaFailureMigration, /v_status := 'blocked'/);
  assert.match(qaFailureMigration, /v_event := 'blocked'/);
  assert.match(qaFailureMigration, /when v_status in \('completed','failed','blocked'\) or p_stage = 'pr_created' then null/);
  assert.match(qaFailureMigration, /check \(status in \('queued','claimed','in_progress','awaiting_approval'/);
  assert.match(qaFailureMigration, /when 'pr_created' then[\s\S]*?v_status := 'awaiting_approval'/);
});

test("the merged lifecycle keeps CI failure, PR creation failure, and unavailable QA outcomes", () => {
  for (const stage of ["pr_ci_failed", "pr_creation_failed", "qa_unavailable"]) {
    assert.match(qaFailureMigration, new RegExp(`when '${stage}' then`));
  }
  assert.match(qaFailureMigration, /p_stage in \('pr_created','pr_ci_failed'\) and\s+\(p_pr_number is null/);
  assert.match(qaFailureMigration, /p_stage in \('pr_created','pr_ci_failed'\) and \(p_pr_url is null or p_commit_sha is null\)/);
  assert.match(qaFailureMigration, /if p_stage = 'pr_ci_failed' then[\s\S]*?'stage','pr_created'[\s\S]*?'stage',p_stage/);
  assert.match(qaFailureMigration, /when 'pr_creation_failed' then[\s\S]*?v_status := 'failed'/);
  assert.match(qaFailureMigration, /finished_at = case when v_status in \('completed','failed'\) then pg_catalog\.now\(\) else null end/);
  assert.match(qaFailureMigration, /when 'qa_unavailable' then[\s\S]*?v_status := 'blocked'/);
  assert.match(qaFailureMigration, /when 'pr_ci_failed' then[\s\S]*?v_status := 'blocked'[\s\S]*?v_event := 'blocked'/);
  assert.match(qaFailureMigration, /when v_status in \('completed','failed','blocked'\) or p_stage = 'pr_created' then null/);
  assert.match(runFenceMigration, /public\.advance_fam_agent_coder_task\(uuid,text,text,integer,text,text\)/);
});

test("PR number, URL, and commit SHA are recorded together with the lifecycle event", () => {
  assert.match(qaFailureMigration, /add column if not exists pr_url text/i);
  assert.match(qaFailureMigration, /add column if not exists commit_sha text/i);
  assert.match(qaFailureMigration, /pr_url = coalesce\(p_pr_url, t\.pr_url\)/);
  assert.match(qaFailureMigration, /commit_sha = coalesce\(p_commit_sha, t\.commit_sha\)/);
  assert.match(qaFailureMigration, /drop function if exists public\.advance_fam_agent_coder_task\(uuid, text, text, integer\)/);
  assert.match(qaFailureMigration, /p_pr_url text default null/);
  assert.match(qaFailureMigration, /p_commit_sha text default null/);
  assert.match(qaFailureMigration, /jsonb_build_object\('pr_url',p_pr_url,'commit_sha',p_commit_sha\)/);
  assert.match(qaFailureMigration, /github\\\.com\/spartakdubov059\/fam-website\/pull/);
  assert.match(qaFailureMigration, /grant execute on function public\.advance_fam_agent_coder_task\(uuid,text,text,integer,text,text\) to service_role/i);
  assert.match(workflow, /gh pr view "\$PR_NUMBER" --repo "\$GITHUB_REPOSITORY" --json url,headRefOid/);
  assert.match(workflow, /FAM_PR_URL="\$\(jq -er '\.url'/);
  assert.match(workflow, /FAM_COMMIT_SHA=.*headRefOid/);
});

test("Qwen's bridge cannot claim owner approval, merge, or post-merge verification", () => {
  assert.doesNotMatch(migration, /when '(owner_approved|merged|postmerge_verified)'/);
  assert.doesNotMatch(workflow, /gh pr merge|git push origin main/);
  assert.match(workflow, /решения владельца/);
});

test("scheduled runs without a queued task skip model download and build", () => {
  assert.ok(workflow.indexOf("Получить одно безопасное задание") < workflow.indexOf("Скачать бесплатную модель"));
  assert.match(workflow, /steps\.coder-queue\.outputs\.claimed/);
  assert.match(workflow, /Разрешённой задачи нет; загрузка модели и сборка пропущены/);
  assert.match(workflow, /steps\.preflight\.outputs\.schedule_enabled == 'true'/);
  assert.ok(workflow.indexOf("Собрать llama.cpp") < workflow.indexOf("Начать аренду после дорогой подготовки модели"));
  assert.ok(workflow.indexOf("Начать аренду после дорогой подготовки модели") < workflow.indexOf("Запустить локальную модель"));
});
