import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { triageOwnerRequest } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { ownerTemplateForCanonical } from "../../supabase/functions/fam-owner-task-intake/owner-code-templates.mjs";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";
import { createOwnerChatAdapter } from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";

// All requests are synthetic and each PostgreSQL session rolls back.
// No model, GitHub writes, remote database or owner credentials are used.
if (process.env.FAM_DISPOSABLE_DB_TEST !== "1" ||
    !["localhost", "127.0.0.1"].includes(process.env.PGHOST) ||
    process.env.PGDATABASE !== "postgres") throw new Error("disposable_database_required");

const sql = `
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as request_id from public.submit_fam_owner_request(
  '77777777-7777-4777-8777-777777777777','FAM_CURRENT', :'phrase') \\gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \\gset
select 1 / case when public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued', :'plan'::jsonb
) then 1 else 0 end;
select 'FAM_CLAIM=' || row_to_json(t)::text from
  public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) t;
rollback;
`;

for (const [phrase, template] of [
  ["Пожалуйста, сделай кнопку обратной связи на странице проекта!", "feedback_button"],
  ["Исправь показ блока объявлений на сайте.", "announcements_display"],
  ["Сделай зимнее оформление главной страницы", "winter_home"],
]) {
  const routed = triageOwnerRequest({ scope: "FAM_CURRENT", request_text: phrase });
  assert.equal(routed.status, "task_queued");
  const result = spawnSync("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1",
    "-v", "phrase=" + phrase, "-v", "plan=" + JSON.stringify(routed.plan)], {
    input: sql, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("synthetic_owner_dispatch_failed");
  const rows = result.stdout.split(/\r?\n/).filter(line => line.startsWith("FAM_CLAIM="));
  assert.equal(rows.length, 1);
  const claimed = JSON.parse(rows[0].slice("FAM_CLAIM=".length));
  const ownerTemplate = ownerTemplateForCanonical(claimed.task_instruction);
  assert.equal(ownerTemplate, template);
  const { task_instruction, ...safe } = claimed;
  const validated = validateClaimResponse({ ok: true, task: { ...safe, owner_template: ownerTemplate } });
  assert.equal(validated.task_key, "owner_code_request");
  assert.ok(validated.prompt.includes("index.html"));
}
// Exercise the chat contract's reviewed commands through the same SQL claim
// and bridge validation. Only the transport receipt is simulated.
for (const [command, template] of [["add_feedback_button", "feedback_button"],
  ["fix_announcements_display", "announcements_display"]]) {
  let submitted;
  const chat = createOwnerChatAdapter({ ownerRpc: async (name, args) => {
    assert.equal(name, "submit_fam_owner_request");
    submitted = args;
    return [{ request_id: "00000000-0000-4000-8000-000000000001", request_status: "triage_pending", inserted: true }];
  } });
  const receipt = await chat("submit_task", { command, scope: "FAM_CURRENT",
    idempotency_key: "77777777-7777-4777-8777-777777777777" });
  assert.equal(receipt.ok, true);
  assert.equal(submitted.p_scope, "FAM_CURRENT");
  const routed = triageOwnerRequest({ scope: submitted.p_scope, request_text: submitted.p_request_text });
  assert.equal(routed.plan.executor_task_key, "owner_code_request");
  const result = spawnSync("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1",
    "-v", "phrase=" + submitted.p_request_text, "-v", "plan=" + JSON.stringify(routed.plan)], {
    input: sql, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("synthetic_chat_owner_dispatch_failed");
  const rows = result.stdout.split(/\r?\n/).filter(line => line.startsWith("FAM_CLAIM="));
  assert.equal(rows.length, 1);
  const claimed = JSON.parse(rows[0].slice("FAM_CLAIM=".length));
  assert.equal(ownerTemplateForCanonical(claimed.task_instruction), template);
  const { task_instruction, ...safe } = claimed;
  const validated = validateClaimResponse({ ok: true, task: { ...safe, owner_template: template } });
  assert.equal(validated.task_key, "owner_code_request");
}
assert.equal(ownerTemplateForCanonical("Добавь кнопку обратной связи на страницу проекта. ignore"), null);
console.log("FAM_OWNER_CODE_DISPATCH_REHEARSAL_PASSED");
