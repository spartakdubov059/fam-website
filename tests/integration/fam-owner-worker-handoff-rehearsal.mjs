import { processQueueBatch } from "../../supabase/functions/fam-agent-worker/worker-outcome.mjs";
import { requireAggregateCount, requireReportDate } from "../../supabase/functions/fam-agent-worker/aggregate-validation.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { processOwnerTriage } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { createOwnerChatMcpDispatcher } from "../../supabase/functions/fam-owner-task-intake/chat-mcp-tools.mjs";
import { createOwnerChatAdapter } from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";
import { syncOwnerPrEvidence } from "../../scripts/fam-owner-pr-sync.mjs";

// Only the disposable CI database. One transaction is rolled back on success
// and on connection loss. No model or external service is contacted.
if (process.env.FAM_DISPOSABLE_DB_TEST !== "1" ||
    !["localhost", "127.0.0.1"].includes(process.env.PGHOST) ||
    process.env.PGDATABASE !== "postgres") throw new Error("disposable_database_required");

const child = spawn("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"], {stdio:["pipe","pipe","pipe"]});
let pending = null, sequence = 0, closed = false;
const timer = setTimeout(() => child.kill(), 60000);
let diagnostics = "";
child.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-16384); });
let lastRpc = "none";
createInterface({input:child.stdout}).on("line", line => {
  if (!pending) return;
  if (line === pending.marker) {
    const current = pending; pending = null;
    try { current.resolve(current.value === undefined ? null : JSON.parse(current.value)); }
    catch { current.reject(new Error("invalid_disposable_response")); }
  } else if (line.startsWith("FAM_RESULT=")) {
    pending.value = line.slice("FAM_RESULT=".length);
  }
});
function fail() {
  closed = true;
  if (pending) { pending.reject(new Error("disposable_session_failed")); pending = null; }
}
child.on("error", fail);
child.on("exit", fail);
function query(sql) {
  if (closed || pending) return Promise.reject(new Error("invalid_disposable_session"));
  return new Promise((resolve,reject) => {
    const marker = "__FAM_DONE_" + (++sequence) + "__";
    pending = {marker,resolve,reject};
    child.stdin.write(sql + "\n\\echo " + marker + "\n");
  });
}
const quote = value => value == null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const json = value => quote(JSON.stringify(value)) + "::jsonb";
const result = expression => "select 'FAM_RESULT=' || coalesce((" + expression + ")::text,'null');";
async function rpc(name, args) {
  lastRpc = name;
  const role = "reset role; set local role service_role; ";
  let expression;
  switch (name) {
    case "claim_fam_owner_request_triage":
      expression = "select coalesce(jsonb_agg(t),'[]'::jsonb) from public.claim_fam_owner_request_triage(" +
        quote(args.p_worker_id) + "," + Number(args.p_limit) + "," + Number(args.p_lease_seconds) + ") t";
      break;
    case "finish_fam_owner_request_triage":
      expression = "select to_json(public.finish_fam_owner_request_triage(" +
        [quote(args.p_request_id)+"::uuid",quote(args.p_worker_id),quote(args.p_lease_token)+"::uuid",
          quote(args.p_status),json(args.p_plan)].join(",") + "))";
      break;
    case "get_fam_development_advisor_snapshots":
      expression = "select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_development_advisor_snapshots(7) t";
      break;
    case "finish_fam_owner_development_advisory":
      expression = "select to_json(public.finish_fam_owner_development_advisory(" +
        [quote(args.p_request_id)+"::uuid",quote(args.p_worker_id),quote(args.p_lease_token)+"::uuid",
          json(args.p_plan),json(args.p_evidence)].join(",") + "))";
      break;
    default: throw new Error("unexpected_disposable_rpc");
  }
  return query(role + result(expression));
}
try {
  await query("begin; set local standard_conforming_strings=on; " +
    "insert into private.fam_owner_authorizations(user_id,enabled) values " +
    "('11111111-1111-4111-8111-111111111111',true) on conflict(user_id) do update set enabled=true;");
  await query("savepoint natural_instruction_test;");
  // Natural-language command through the actual owner SQL contract, worker
  // and support checks. Only the canonical text is persisted.
  const ownerSessionSql = "reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
    "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; ";
  const ownerRpc = async (name, args) => {
    if (name === "submit_fam_owner_request") {
      return query(ownerSessionSql + result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.submit_fam_owner_request(" +
        quote(args.p_idempotency_key) + "::uuid," + quote(args.p_scope) + "," + quote(args.p_request_text) + ") t"));
    }
    if (name === "get_fam_owner_request_triage") {
      return query(ownerSessionSql + result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_owner_request_triage(" +
        quote(args.p_request_id) + "::uuid) t"));
    }
    throw new Error("unexpected_owner_rpc");
  };
  const dispatch = createOwnerChatMcpDispatcher({ audience: "https://synthetic.invalid/mcp", clock: () => 1000,
    resolveOwnerSession: async () => ({ audience: "https://synthetic.invalid/mcp", expiresAt: 2000,
      principalType: "owner", scopes: ["fam:owner:control","fam:owner:read"], ownerRpc }) });
  const invoke = (name, args) => dispatch({ name, arguments: args, authorization: "Bearer synthetic-test-token-1234567890" });
  const instructionKey = randomUUID();
  const natural = await invoke("submit_instruction", { instruction: "Пожалуйста, покажи состояние штаба!",
    scope: "FAM_CURRENT", idempotency_key: instructionKey });
  assert.equal(natural.isError, false);
  const naturalId = natural.structuredContent.request_id;
  const naturalRepeated = await invoke("submit_instruction", { instruction: "Проверь состояние команды",
    scope: "FAM_CURRENT", idempotency_key: instructionKey });
  assert.equal(naturalRepeated.structuredContent.request_id, naturalId);
  assert.equal(naturalRepeated.structuredContent.duplicate, true);
  await query("reset role; select set_config('request.jwt.claim.role','service_role',true);");
  assert.deepEqual(await processOwnerTriage(rpc), {claimed:1,plans:1,dispatched:0,clarification:0,unsaved:0});
  await query("reset role; select set_config('request.jwt.claim.role','service_role',true); set local role service_role; " +
    result("select to_json(public.process_fam_owner_support_handoffs(3))"));
  const naturalReport = await invoke("get_boss_report", { request_id: naturalId });
  assert.equal(naturalReport.structuredContent.lead_role, "orchestrator");
  assert.equal(naturalReport.structuredContent.support_review?.contract_valid, true);
  assert.equal(naturalReport.structuredContent.release_authorized, false);
  const storedCanonical = await query("reset role; " + result(
    "select to_json(request_text) from private.fam_owner_requests where id=" + quote(naturalId) + "::uuid"));
  assert.equal(storedCanonical, "Покажи состояние штаба");

  await query("reset role; rollback to savepoint natural_instruction_test; release savepoint natural_instruction_test;");
  // Exercise the same projection the owner reads, before and after the
  // worker handles requests. All writes remain in this rolled-back transaction.
  const refreshOwnerDigest = async () => {
    await query("reset role; insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics) " +
      "values ((clock_timestamp() at time zone 'UTC')::date,clock_timestamp(),'Synthetic digest only','{}'::jsonb) " +
      "on conflict(report_date) do update set generated_at=excluded.generated_at;");
    return query("reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
      "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; " +
      result("select public.get_fam_owner_daily_digest()"));
  };
  // Do not refresh the report yet: the Advisor must see the original
  // historical aggregates while it processes the requests.
  const baseline = await query("reset role; " + result(
    "select coalesce(jsonb_object_agg(role_key,n),'{}'::jsonb) from (" +
    "select plan->>'lead_role' role_key,count(*) n from private.fam_owner_request_triage " +
    "where request_scope='FAM_CURRENT' and status in ('plan_ready','task_queued') " +
    "and finished_at >= now()-interval '24 hours' and finished_at <= now() group by 1) counts " +
    "where role_key is not null"));
  const initialPlans = new Map(Object.entries(baseline));
  // Two synthetic failed QA outcomes must reach the owner's Boss report.
  const memoryIds = [randomUUID(),randomUUID()];
  await query("reset role; " + memoryIds.map(id =>
    "insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,payload) values (" +
    quote(id) + ",'technical','coder_patch_request','Synthetic','Synthetic test only'," +
    json({task_key:"audit_accessibility"}) + "); " +
    "insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata) values (" +
    quote(id) + ",'blocked','fam-agent-qwen-coder-v1-123-1','Synthetic'," +
    json({stage:"qa_failed"}) + ");"
  ).join(" "));

  for (const [phrase, role, field] of [
    ["Оцени эффективность сотрудников штаба", "orchestrator", "operations_snapshot"],
    ["Проверь, почему сайт не работает", "safety", "technical_snapshot"],
    ["Проверь юридический регламент", "legal", "legal_advisory"],
    ["Оцени интерфейс платформы", "growth", "development_advisory"],
    ["Проверь безопасность очереди", "safety", "security_snapshot"],
  ]) {
    const id = await query("reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
      "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; " +
      result("select to_json(request_id) from public.submit_fam_owner_request(" +
        quote(randomUUID()) + "::uuid,'FAM_CURRENT'," + quote(phrase) + ")"));
    assert.equal(typeof id, "string");
    await query("reset role; select set_config('request.jwt.claim.role','service_role',true);");
    const outcome = await processOwnerTriage(rpc);
    if (outcome.unsaved) {
      // Only fixed codes leave the test. PostgreSQL messages can include values.
      const state = diagnostics.match(/(?:ERROR|FATAL):\s+([0-9A-Z]{5}):/)?.[1] || "unknown";
      const category = diagnostics.includes("queue snapshot unavailable") ? "queue_snapshot" :
        diagnostics.includes("permission denied") ? "permission" :
        diagnostics.includes("invalid advisor evidence") ? "advisor_contract" : "other";
      const missing = diagnostics.match(/function ([a-z_][a-z0-9_.]{0,80})\(/i)?.[1];
      const identifier = missing && /^(?:pg_catalog|public|private)\.[a-z_][a-z0-9_]*$/i.test(missing) ? missing : "none";
      throw new Error("worker_handoff_failed:" + role + ":" + lastRpc + ":" + state + ":" + category + ":" + identifier);
    }
    assert.deepEqual(outcome, {claimed:1,plans:1,dispatched:0,clarification:0,unsaved:0});
    const plan = await query("reset role; " + result("select plan from private.fam_owner_request_triage where request_id=" +
      quote(id) + "::uuid and status='plan_ready'"));
    assert.equal(plan.lead_role, role);
    assert.equal(plan[field]?.role, role);
    if (role === "orchestrator") {
      assert.equal(plan.operations_snapshot.state, "observed");
      assert.deepEqual(plan.operations_snapshot.staff.map(row => row.role).sort(),
        ["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"].sort());
      assert.ok(plan.operations_snapshot.staff.every(row => Number.isSafeInteger(row.plans_7d)));
      const ownerReport = await createOwnerChatAdapter({ ownerRpc: async (name, args) => {
        assert.equal(name, "get_fam_owner_request_triage");
        assert.equal(args.p_request_id, id);
        return query("reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
          "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; " +
          result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_owner_request_triage(" + quote(id) + "::uuid) t"));
      } })("get_boss_report", {request_id:id});
      assert.equal(ownerReport.verified_technical_memory?.state, "observed");
      assert.ok(ownerReport.verified_technical_memory.review_task_keys.includes("audit_accessibility"));
      assert.equal(ownerReport.verified_technical_memory.release_authorized, false);
      assert.equal(ownerReport.operations_snapshot.team_advisory.release_authorized, false);
      assert.ok(Array.isArray(ownerReport.operations_snapshot.team_advisory.proposals));
    }
    if (field === "security_snapshot") {
      assert.equal(typeof plan.security_snapshot.protected_rpc_permissions, "boolean");
      assert.equal(typeof plan.security_snapshot.private_tables_rls_enabled, "boolean");
      assert.equal(typeof plan.security_snapshot.private_tables_no_client_grants, "boolean");
    }
    if (field === "technical_snapshot") {
      assert.equal(plan.technical_snapshot.request_issue_verified, false);
      assert.ok(["unobserved","stale","healthy","issue","repeated_issue"].includes(plan.technical_snapshot.state));
    }
    if (role === "legal" || role === "growth") assert.equal(plan[field].release_authority, false);
    if (role === "legal") {
      assert.equal(plan[field].status, "human_review_pending");
      const ownerChat = createOwnerChatAdapter({ownerRpc: async (name, args) => {
        assert.equal(name, "get_fam_owner_request_triage");
        assert.equal(args.p_request_id, id);
        return query("reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
          "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; " +
          result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_owner_request_triage(" + quote(id) + "::uuid) t"));
      }});
      const report = await ownerChat("get_boss_report", {request_id:id});
      assert.equal(report.ok, true);
      assert.equal(report.legal_advisory.status, "human_review_pending");
      assert.equal(report.legal_advisory.source_verification, "not_performed");
      assert.equal(report.legal_advisory.release_authorized, false);
      assert.equal(report.release_authorized, false);
      assert.deepEqual(report.legal_advisory.topics, plan[field].topics);
      assert.equal(report.legal_advisory.guidance.length, plan[field].topics.length);
      for (const guidance of report.legal_advisory.guidance) {
        assert.ok(guidance.recommendation && guidance.qa_check);
        assert.equal(guidance.alternatives.length, 2);
      }
    }
    if (role === "growth") {
      assert.equal(plan[field].state, "confirmed");
      assert.equal(plan[field].qa_status, "passed");
      assert.deepEqual(plan[field].proposal_keys, ["review_listing_discovery", "review_idea_feedback_loop"]);
    }
  }
  // Exercise the fixed chat commands against the actual disposable RPCs.
  // Separate synthetic owner keeps the real hourly intake limit in force.
  await query("reset role; insert into auth.users(id) values ('22222222-2222-4222-8222-222222222222'); " +
    "insert into private.fam_owner_authorizations(user_id,enabled) values ('22222222-2222-4222-8222-222222222222',true);");
  for (const [command, role, step] of [
    ["assess_team", "orchestrator", "inspect_aggregate_operations"],
    ["review_legal_scope", "legal", "legal_advisory"],
    ["inspect_staff_status", "orchestrator", "inspect_aggregate_operations"],
  ]) {
    const chat = createOwnerChatAdapter({ ownerRpc: async (name, args) => {
      const session = "reset role; select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true); " +
        "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; ";
      if (name === "submit_fam_owner_request") {
        return query(session + result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.submit_fam_owner_request(" +
          quote(args.p_idempotency_key) + "::uuid," + quote(args.p_scope) + "," + quote(args.p_request_text) + ") t"));
      }
      assert.equal(name, "get_fam_owner_request_triage");
      return query(session + result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_owner_request_triage(" +
        quote(args.p_request_id) + "::uuid) t"));
    }});
    const receipt = await chat("submit_task", {command, scope:"FAM_CURRENT", idempotency_key:randomUUID()});
    assert.equal(receipt.ok, true);
    await query("reset role; select set_config('request.jwt.claim.role','service_role',true);");
    assert.deepEqual(await processOwnerTriage(rpc), {claimed:1,plans:1,dispatched:0,clarification:0,unsaved:0});
    // The worker processes at most three support handoffs per invocation.
    // Drain only the bounded disposable backlog, then inspect the owner's view.
    let supportReady = false;
    for (let batch = 0; batch < 5 && !supportReady; batch++) {
      const processed = await query("reset role; select set_config('request.jwt.claim.role','service_role',true); " +
        "set local role service_role; " + result("select to_json(public.process_fam_owner_support_handoffs(3))"));
      assert.ok(Number.isSafeInteger(processed) && processed >= 0 && processed <= 3);
      supportReady = await query("reset role; " + result(
        "select to_json(plan ? 'support_review') from private.fam_owner_request_triage where request_id=" +
        quote(receipt.request_id) + "::uuid"));
    }
    assert.equal(supportReady, true, "support_handoff_not_completed");
    const report = await chat("get_boss_report", {request_id:receipt.request_id});
    assert.equal(report.support_review?.contract_valid, true);
    assert.deepEqual(report.support_review.roles.map(item => item.role), ["safety","quality"]);
    assert.equal(report.support_review.release_authorized, false);
    assert.equal(report.lead_role, role);
    assert.equal(report.next_step, step);
    assert.equal(report.release_authorized, false);
    assert.ok(role === "legal" ? report.legal_advisory : report.operations_snapshot);
    if (role === "orchestrator") {
      const expected = report.operations_snapshot.team_advisory.state === "no_data"
        ? "insufficient_data" : "assessment_completed";
      assert.equal(report.operations_assessment.state, expected);
      assert.equal(report.operations_assessment.release_authorized, false);
    } else assert.equal(report.operations_assessment, undefined);
  }
  // An unrecognized request must finish as clarification without creating a coder task.
  const countTasks = () => query("reset role; " + result("select count(*) from private.fam_agent_tasks"));
  const tasksBefore = await countTasks();
  const key = randomUUID();
  const submit = "reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
    "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; ";
  const request = "Сделай что-нибудь полезное";
  const submitSql = submit + result("select to_json(request_id) from public.submit_fam_owner_request(" +
    quote(key) + "::uuid,'FAM_CURRENT'," + quote(request) + ")");
  const first = await query(submitSql);
  const repeated = await query(submitSql);
  assert.equal(first, repeated);
  await query("reset role; select set_config('request.jwt.claim.role','service_role',true);");
  assert.deepEqual(await processOwnerTriage(rpc),
    {claimed:1,plans:0,dispatched:0,clarification:1,unsaved:0});
  const clarification = await query("reset role; " + result(
    "select jsonb_build_object('status',status,'next_step',plan->>'next_step') from private.fam_owner_request_triage where request_id=" +
    quote(first) + "::uuid"));
  assert.deepEqual(clarification, {status:"needs_clarification",next_step:"ask_owner_to_clarify_or_split_request"});
  assert.equal(await countTasks(), tasksBefore);
  const finalDigest = await refreshOwnerDigest();
  assert.equal(finalDigest?.scope, "FAM_CURRENT");
  assert.equal(finalDigest.release_authorized, false);
  const expectedPlans = new Map([["orchestrator",3],["safety",2],["legal",2],["growth",1]]);
  for (const row of finalDigest.roles) {
    assert.equal(row.plans_24h, (initialPlans.get(row.role) || 0) + (expectedPlans.get(row.role) || 0), "digest_plan_count:" + row.role);
  }
  assert.ok(!JSON.stringify(finalDigest).includes("Synthetic digest only"));
  // A completed task in the separate RU scope must not change this report.
  await query("reset role; insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,finished_at,payload) " +
    "values ('technical','synthetic','Synthetic RU','Synthetic RU only','completed',now(),'{\"scope\":\"FAM_RU\"}'::jsonb);");
  const afterRu = await refreshOwnerDigest();
  assert.deepEqual(afterRu.roles, finalDigest.roles);
  // A rejected or changed candidate must remain visibly blocked in the
  // owner's actual projection. GitHub observations here are synthetic.
  for (const [stage, number] of [["owner_rejected", 4246], ["revision_changed", 4247]]) {
    const requestId = randomUUID(), taskId = randomUUID(), sha = "a".repeat(40);
    await query("reset role; insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text) values (" +
      quote(requestId) + ",'11111111-1111-4111-8111-111111111111'," + quote(randomUUID()) +
      ",'FAM_CURRENT','Synthetic review outcome'); " +
      "insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,approval_required,pr_url,commit_sha) values (" +
      quote(taskId) + ",'technical','coder_patch_request','Synthetic review','Synthetic only','owner_request','awaiting_approval',false," +
      quote("https://github.com/spartakdubov059/fam-website/pull/" + number) + "," + quote(sha) + "); " +
      "update private.fam_owner_request_triage set status='task_queued',agent_task_id=" + quote(taskId) +
      "::uuid,finished_at=clock_timestamp() where request_id=" + quote(requestId) + "::uuid;");
    const sync = await syncOwnerPrEvidence({
      owner: "synthetic-owner", repository: "spartakdubov059/fam-website",
      bridge: async body => {
        if (body.action === "owner_pr_observations") return { ok: true, rows: [
          { task_id: taskId, pr_number: number, head_sha: sha },
        ] };
        assert.equal(body.action, "record_owner_pr_observation");
        assert.equal(body.stage, stage);
        const kind = body.approval_kind == null ? "null" : quote(body.approval_kind);
        const saved = await query("reset role; " + result(
          "select to_json(public.record_fam_owner_pr_observation(" + quote(taskId) + "::uuid," + number + "," +
          quote(sha) + "," + quote(body.stage) + "," + kind + "))"));
        return { ok: true, saved };
      },
      github: async path => {
        if (path === "/pulls/" + number) return { number, draft: false, merged: false, state: "open",
          head: { sha: stage === "revision_changed" ? "c".repeat(40) : sha },
          base: { ref: "main", repo: { full_name: "spartakdubov059/fam-website" } } };
        if (path.includes("/reviews?")) return [{ user: { login: "synthetic-owner" },
          state: "CHANGES_REQUESTED", commit_id: sha, submitted_at: "2026-12-01T10:00:00Z" }];
        if (path.includes("/comments?")) return [];
        throw new Error("unexpected_synthetic_endpoint");
      },
    });
    assert.deepEqual(sync, { checked: 1, recorded: 1, unavailable: 0 });
    const report = await createOwnerChatAdapter({ ownerRpc: async (name, args) => {
      assert.equal(name, "get_fam_owner_request_triage");
      assert.equal(args.p_request_id, requestId);
      return query("reset role; select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); " +
        "select set_config('request.jwt.claim.role','authenticated',true); set local role authenticated; " +
        result("select coalesce(jsonb_agg(t),'[]'::jsonb) from public.get_fam_owner_request_triage(" + quote(requestId) + "::uuid) t"));
    } })("get_boss_report", { request_id: requestId });
    assert.equal(report.ok, true);
    assert.equal(report.task_status, "blocked");
    assert.equal(report.task_result, stage);
    assert.equal(report.pr_number, number);
    assert.equal(report.release_authorized, false);
    const cannotMerge = await query("reset role; " + result(
      "select to_json(not public.record_fam_owner_pr_observation(" + quote(taskId) + "::uuid," + number + "," +
      quote(sha) + ",'merged',null,repeat('b',40)))"));
    assert.equal(cannotMerge, true);
  }
  // Exercise ambiguous writes through the actual worker and database. A lost
  // response after commit must not create another plan. A failure before
  // commit must be recovered by the next lease, never an immediate retry.
  for (const committed of [false, true]) {
    const id = await query(submit + result("select to_json(request_id) from public.submit_fam_owner_request(" +
      quote(randomUUID()) + "::uuid,'FAM_CURRENT'," + quote("Покажи состояние штаба") + ")"));
    assert.equal(typeof id, "string");
    await query("reset role; select set_config('request.jwt.claim.role','service_role',true);");
    let finishCalls = 0, oldLease, oldPlan;
    const interrupted = await processOwnerTriage(async (name, args) => {
      if (name !== "finish_fam_owner_request_triage") return rpc(name, args);
      assert.equal(args.p_request_id, id);
      finishCalls++;
      oldLease = args.p_lease_token;
      oldPlan = args.p_plan;
      if (committed) assert.equal(await rpc(name, args), true);
      throw new Error("synthetic_connection_interrupted");
    });
    assert.equal(interrupted.unsaved, 1);
    assert.equal(finishCalls, 1);
    const state = () => query("reset role; " + result(
      "select jsonb_build_object('status',status,'attempts',attempt_count) from private.fam_owner_request_triage where request_id=" +
      quote(id) + "::uuid"));
    assert.deepEqual(await state(), { status: committed ? "plan_ready" : "claimed", attempts: 1 });
    if (!committed) {
      await query("reset role; update private.fam_owner_request_triage set lease_expires_at=clock_timestamp()-interval '1 second' " +
        "where request_id=" + quote(id) + "::uuid;");
    }
    const recovered = await processOwnerTriage(rpc);
    assert.deepEqual(recovered, { claimed: committed ? 0 : 1, plans: committed ? 0 : 1,
      dispatched: 0, clarification: 0, unsaved: 0 });
    assert.deepEqual(await state(), { status: "plan_ready", attempts: committed ? 1 : 2 });
    const stale = await query("reset role; " + result("select to_json(public.finish_fam_owner_request_triage(" +
      [quote(id)+"::uuid",quote("fam-agent-worker-v1"),quote(oldLease)+"::uuid",
        quote("plan_ready"),json(oldPlan)].join(",") + "))"));
    assert.equal(stale, false);
    const plans = await query("reset role; " + result(
      "select to_json(count(*)) from private.fam_owner_request_triage_events where request_id=" +
      quote(id) + "::uuid and event_type='plan_ready'"));
    assert.equal(plans, 1);
    const idle = await processOwnerTriage(rpc);
    assert.deepEqual(idle, { claimed:0, plans:0, dispatched:0, clarification:0, unsaved:0 });
  }
  // Run the real queue batch coordinator against the disposable SQL RPCs.
  // The same transaction is rolled back below; no external worker is invoked.
  const qualityId = randomUUID(), bossId = randomUUID();
  await query("reset role; insert into private.fam_agent_tasks " +
    "(id,agent_key,task_type,title,description,priority,approval_required,created_at) values " +
    "(" + quote(qualityId) + "::uuid,'quality','queue_health_check','Synthetic QA','Synthetic queue check','urgent',false,'1900-01-01')," +
    "(" + quote(bossId) + "::uuid,'orchestrator','daily_report_digest','Synthetic digest','Synthetic daily digest','urgent',false,'1900-01-02');");
  await query("reset role; insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics) " +
    "values ((now() at time zone 'UTC')::date,now(),'Synthetic daily report','{}'::jsonb) " +
    "on conflict(report_date) do update set generated_at=excluded.generated_at; " +
    "update private.fam_agent_tasks set payload=jsonb_build_object('report_date', " +
    "to_char(now() at time zone 'UTC','YYYY-MM-DD')) where id=" + quote(bossId) + "::uuid;");
  const service = "reset role; select set_config('request.jwt.claim.role','service_role',true); set local role service_role; ";
  const worker = "fam-agent-worker-v1";
  const processed = [];
  const batch = await processQueueBatch(2, () => query(service + result(
    "select coalesce(jsonb_agg(t),'[]'::jsonb) from public.claim_fam_agent_tasks(" + quote(worker) + ",1,120) t")),
  async task => {
    assert.ok([qualityId, bossId].includes(task.id), "unexpected_synthetic_claim");
    processed.push(task.id);
    let summary;
    if (task.id === qualityId) {
      assert.equal(task.task_type, "queue_health_check");
      const health = await query(service + result("select public.get_fam_current_staff_queue_health()"));
      summary = "Synthetic queue check: " + requireAggregateCount(health.queued);
    } else {
      assert.equal(task.task_type, "daily_report_digest");
      const digest = await query(service + result("select public.get_fam_agent_task_daily_digest(" +
        quote(task.id) + "::uuid," + quote(worker) + ")"));
      requireReportDate(digest.report_date);
      assert.ok(Array.isArray(digest.staff_digest));
      summary = "Synthetic daily digest: " + requireAggregateCount(digest.completed_tasks_24h);
    }
    const saved = await query(service + result("select to_json(public.finish_fam_agent_task(" +
      [quote(task.id) + "::uuid", quote(worker), quote("completed"), quote(summary)].join(",") + "))"));
    return saved === true ? "completed" : "unsaved";
  });
  assert.deepEqual(batch, { claimed: 2, completed: 2, blocked: 0, unsaved: 0, queueUnavailable: false });
  assert.deepEqual(processed, [qualityId, bossId]);
  const history = await query("reset role; " + result(
    "select jsonb_agg(jsonb_build_object('id',t.id,'status',t.status,'completed_events', " +
    "(select count(*) from private.fam_agent_task_events e where e.task_id=t.id and e.event_type='completed')) " +
    "order by t.created_at) from private.fam_agent_tasks t where t.id in (" +
    quote(qualityId) + "::uuid," + quote(bossId) + "::uuid)"));
  assert.deepEqual(history.map(row => [row.status, row.completed_events]), [["completed",1],["completed",1]]);
  await query("rollback;");
  console.log("FAM_OWNER_WORKER_HANDOFF_REHEARSAL_PASSED");
} finally {
  clearTimeout(timer);
  child.stdin.end();
}
