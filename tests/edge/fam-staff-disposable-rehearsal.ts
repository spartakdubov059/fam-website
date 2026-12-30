// CI-only integration rehearsal. Actual Edge handlers use a local PostgreSQL
// transaction in place of PostgREST. No model, network or production credentials.
import { bridgeRequest } from "../../scripts/fam-agent-bridge.mjs";
import { processOwnerTriage } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { createOwnerChatAdapter } from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";
const RPC = {
  confirm_fam_qwen_pr_record: [["p_task_id","uuid"],["p_worker_id","text"],["p_pr_number","integer"],["p_pr_url","text"],["p_commit_sha","text"]],
  get_fam_agent_queue_health: [],
  get_fam_current_staff_queue_health: [],
  get_fam_development_advisor_snapshots: [["p_days","integer"], true],
  get_fam_agent_task_system_health: [["p_task_id","uuid"],["p_worker_id","text"]],
  finish_fam_technical_health_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_healthy","boolean"],["p_reasons","text[]"],["p_summary","text"]],
  finish_fam_agent_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_status","text"],["p_summary","text"]],
  claim_fam_agent_tasks: [["p_worker_id","text"],["p_limit","integer"],["p_lease_seconds","integer"], true],
  claim_fam_owner_request_triage: [["p_worker_id","text"],["p_limit","integer"],["p_lease_seconds","integer"], true],
  process_fam_owner_support_handoffs: [["p_limit","integer"]],
  get_fam_staff_handoff_evidence: [true],
  get_fam_staff_deadline_aggregates: [true],
  get_fam_current_staff_task_metrics: [true],
  finish_fam_owner_request_triage: [["p_request_id","uuid"],["p_worker_id","text"],["p_lease_token","uuid"],["p_status","text"],["p_plan","jsonb"]],
  finish_fam_owner_development_advisory: [["p_request_id","uuid"],["p_worker_id","text"],["p_lease_token","uuid"],["p_plan","jsonb"],["p_evidence","jsonb"]],
  confirm_fam_owner_request_result: [["p_request_id","uuid"],["p_worker_id","text"],["p_attempt","integer"],["p_status","text"],["p_plan","jsonb"],["p_evidence","jsonb"]],
  record_fam_worker_execution: [["p_outcome","text"]],
  claim_fam_agent_coder_tasks: [["p_worker_id","text"],["p_limit","integer"],["p_lease_seconds","integer"], true],
  get_fam_qwen_qa_retry_hint: [["p_task_id","uuid"],["p_worker_id","text"]],
  start_fam_agent_coder_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_lease_seconds","integer"]],
  heartbeat_fam_agent_coder_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_lease_seconds","integer"]],
  advance_fam_agent_coder_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_stage","text"],["p_pr_number","integer"],["p_pr_url","text"],["p_commit_sha","text"]],
  finish_fam_agent_coder_task: [["p_task_id","uuid"],["p_worker_id","text"],["p_result_code","text"]],
} as const;

function literal(value: unknown, type: string): string {
  if (value === null) return "null::" + type;
  if (type === "boolean" && typeof value === "boolean") return String(value) + "::boolean";
  if (type === "text[]" && Array.isArray(value) && value.length <= 4 &&
      value.every(item => ["extensions","schedule","cron_execution","rpc_permissions"].includes(item))) {
    return "array[" + value.map(item => "'" + item + "'").join(",") + "]::text[]";
  }
  if (type === "integer" && Number.isSafeInteger(value)) return String(value) + "::integer";
  if (type === "jsonb" && typeof value === "object") value = JSON.stringify(value);
  if (typeof value !== "string" || value.length > 2000) throw new Error("invalid_synthetic_rpc_argument");
  return "'" + value.replaceAll("'", "''") + "'::" + type;
}

class LocalTransaction {
  private child = new Deno.Command("psql", { args: ["-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
    stdin: "piped", stdout: "piped", stderr: "inherit" }).spawn();
  private writer = this.child.stdin.getWriter();
  private reader = this.child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  private pending = "";
  private sequence = 0;
  async query(sql: string): Promise<string> {
    const marker = "FAM_SQL_END_" + (++this.sequence);
    await this.writer.write(new TextEncoder().encode(sql + "\n\\echo " + marker + "\n"));
    while (true) {
      const end = this.pending.indexOf(marker + "\n");
      if (end >= 0) {
        const output = this.pending.slice(0, end).trim();
        this.pending = this.pending.slice(end + marker.length + 1);
        return output;
      }
      const chunk = await this.reader.read();
      if (chunk.done) throw new Error("synthetic_postgres_session_failed");
      this.pending += chunk.value;
    }
  }
  async close() {
    try { await this.writer.write(new TextEncoder().encode("rollback;\n\\q\n")); } catch { /* exited */ }
    try { await this.writer.close(); } catch { /* exited */ }
    await this.child.status;
    try { await this.reader.cancel(); } catch { /* exited */ }
  }
  async rpc(name: string, body: Record<string, unknown>) {
    if (!Object.hasOwn(RPC, name)) throw new Error("unexpected_synthetic_rpc");
    const spec: readonly (readonly [string, string] | true)[] = RPC[name as keyof typeof RPC];
    const fields = spec.filter((item): item is readonly [string, string] => Array.isArray(item));
    if (Object.keys(body).length !== fields.length) throw new Error("invalid_synthetic_rpc_fields");
    const args = fields.map(([key, type]) => key + " => " + literal(body[key], type)).join(",");
    const call = "public." + name + "(" + args + ")";
    const sql = spec.some(item => item === true)
      ? "select coalesce(json_agg(t),'[]'::json) from " + call + " t;"
      : "select coalesce(to_json(" + call + ")::text,'null');";
    return JSON.parse(await this.query(sql));
  }
}

Deno.test("actual Edge worker and bridge complete a synthetic owner task against disposable SQL", async () => {
  const candidateCommit = Deno.env.get("FAM_REPLAY_QA_COMMIT") || "";
  if (Deno.env.get("GITHUB_ACTIONS") !== "true" || Deno.env.get("FAM_DISPOSABLE_DB_TEST") !== "1" ||
      Deno.env.get("PGHOST") !== "localhost" || Deno.env.get("PGDATABASE") !== "postgres" ||
      Deno.env.get("PGUSER") !== "postgres" ||
      Deno.env.get("FAM_REPLAY_QA_SHA") !== "38de1e72e69369dd09a474fec94e3dbd843ad788c8080f1b4db0bf4e3ce4188d" ||
      !/^[0-9a-f]{40}$/.test(candidateCommit)) {
    throw new Error("disposable_ci_database_and_qa_required");
  }
  const keys = ["SUPABASE_URL","SUPABASE_SECRET_KEYS","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_SECRET_KEY","FAM_AGENT_WORKER_TOKEN","FAM_AGENT_QA_TOKEN","SUPABASE_PUBLISHABLE_KEY"];
  const previous = new Map(keys.map(key => [key, Deno.env.get(key)]));
  const originalFetch = globalThis.fetch;
  const descriptor = Object.getOwnPropertyDescriptor(Deno, "serve")!;
  const handlers: ((request: Request) => Promise<Response>)[] = [];
  const workerClaims: string[] = [];
  const workerInvocations = new Set<string>();
  function checkWorkerInvocation(start: number) {
    const claims = workerClaims.slice(start);
    const id = claims[0];
    if (!id || !/^fam-agent-worker-v1-[0-9a-f-]{36}$/.test(id) ||
        claims.some(value => value !== id) || workerInvocations.has(id)) {
      throw new Error("worker_invocation_fence_missing");
    }
    workerInvocations.add(id);
  }
  let failNextTaskFinish = false;
  let loseTechnicalResponse = false;
  let loseOwnerResponse = "";
  let ownerConfirmations = 0;
  let technicalFinishCalls = 0;
  let deadlineOverride: unknown[] | null = null;
  let metricsOverride: unknown[] | null = null;
  const db = new LocalTransaction();
  try {
    await db.query(`begin;
      insert into private.fam_owner_authorizations(user_id,enabled) values ('11111111-1111-4111-8111-111111111111',true)
      on conflict (user_id) do update set enabled=true;
      set local "request.jwt.claim.sub"='11111111-1111-4111-8111-111111111111';`);
    Deno.env.set("SUPABASE_URL", "http://synthetic.invalid");
    Deno.env.set("SUPABASE_SECRET_KEYS", "synthetic-only-key");
    Deno.env.set("SUPABASE_PUBLISHABLE_KEY", "synthetic-public-key");
    Deno.env.set("FAM_AGENT_WORKER_TOKEN", "synthetic-only-worker-token");
    Deno.env.set("FAM_AGENT_QA_TOKEN", "synthetic-only-qa-token");
    Object.defineProperty(Deno, "serve", { configurable: true, writable: true,
      value: (handler: (request: Request) => Promise<Response>) => handlers.push(handler) });
    globalThis.fetch = async (input, init) => {
      const match = /^http:\/\/synthetic\.invalid\/rest\/v1\/rpc\/([a-z_]+)$/.exec(String(input));
      if (!match) throw new Error("unexpected_network");
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body));
      if (match[1] === "submit_fam_owner_request") {
        if (headers.get("apikey") !== "synthetic-public-key" ||
            headers.get("authorization") !== "Bearer synthetic-owner-token-1234567890") {
          return new Response(null, { status: 403 });
        }
        // Simulate verified PostgREST claims; the SQL still checks the allowlist.
        const args = [literal(body.p_idempotency_key,"uuid"), literal(body.p_scope,"text"),
          literal(body.p_request_text,"text")].join(",");
        const rows = JSON.parse(await db.query("reset role; set local \"request.jwt.claim.role\"='authenticated';" +
          "set local role authenticated; select coalesce(jsonb_agg(t),'[]'::jsonb) from public.submit_fam_owner_request(" + args + ") t;"));
        await db.query("reset role; set local \"request.jwt.claim.role\"='service_role'; set local role service_role;");
        return Response.json(rows);
      }
      if (headers.get("apikey") !== "synthetic-only-key") throw new Error("unexpected_network");
      if (match[1] === "get_fam_current_staff_task_metrics" && metricsOverride !== null) return Response.json(metricsOverride);
      if (match[1] === "get_fam_staff_deadline_aggregates" && deadlineOverride !== null) return Response.json(deadlineOverride);
      if (match[1] === "claim_fam_agent_tasks") workerClaims.push(body.p_worker_id);
      if (match[1] === "finish_fam_agent_task" && failNextTaskFinish) {
        failNextTaskFinish = false;
        throw new Error("synthetic_transport_failure");
      }
      // This disposable cluster has no pg_cron extension. Supply a bounded
      // unhealthy infrastructure snapshot; completion still uses real SQL.
      if (match[1] === "get_fam_agent_task_system_health") {
        return Response.json({ overall_ok:false, extensions_ok:false, schedules_ok:false,
          rpc_permissions_ok:true, extensions:{pg_cron:{installed:false},pg_net:{installed:false}},
          scheduled_jobs:[], rpc_permissions:{} });
      }
      const result = await db.rpc(match[1], body);
      if (match[1] === "confirm_fam_owner_request_result") ownerConfirmations++;
      if (match[1] === loseOwnerResponse) {
        loseOwnerResponse = "";
        throw new Error("synthetic_response_lost_after_write");
      }
      if (match[1] === "finish_fam_technical_health_task") {
        technicalFinishCalls++;
        if (loseTechnicalResponse) {
          loseTechnicalResponse = false;
          throw new Error("synthetic_response_lost_after_write");
        }
      }
      return Response.json(result);
    };
    await import("../../supabase/functions/fam-agent-worker/index.ts?disposable");
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?disposable");
    await import("../../supabase/functions/fam-owner-task-intake/index.ts?disposable");
    if (handlers.length !== 3) throw new Error("edge_handlers_missing");
    const intakeBody = { idempotency_key: "55555555-5555-4555-8555-555555555555", scope: "FAM_CURRENT",
      request_text: "Можешь добавить на страницу проекта кнопку обратной связи?", privacy_confirmed: true };
    const intake = (token: string) => handlers[2](new Request("http://synthetic.invalid", { method: "POST",
      headers: { origin: "https://spartakdubov059.github.io", "content-type": "application/json",
        authorization: "Bearer " + token }, body: JSON.stringify(intakeBody) }));
    if ((await intake("synthetic-nonowner-token-1234567890")).status !== 403) throw new Error("intake_foreign_accepted");
    const accepted = await intake("synthetic-owner-token-1234567890");
    const receipt = await accepted.json();
    if (accepted.status !== 202 || !receipt.request_id || receipt.duplicate) throw new Error("intake_not_saved");
    const duplicate = await intake("synthetic-owner-token-1234567890");
    const duplicateReceipt = await duplicate.json();
    if (duplicate.status !== 200 || !duplicateReceipt.duplicate || duplicateReceipt.request_id !== receipt.request_id) {
      throw new Error("intake_duplicate_not_bound");
    }
    async function invoke(index: number, body: object) {
      if (index === 1) {
        return await bridgeRequest({
          url: "http://synthetic.invalid/bridge",
          token: ["qa_passed", "qa_failed", "pr_created"].includes((body as { stage?: string }).stage || "")
            ? "synthetic-only-qa-token" : "synthetic-only-worker-token",
          body,
          fetchImpl: (url: RequestInfo | URL, options?: RequestInit) => handlers[index](new Request(url, options)),
        });
      }
      const start = workerClaims.length;
      const response = await handlers[index](new Request("http://synthetic.invalid", { method: "POST",
        headers: { "content-type": "application/json", "x-fam-agent-token": "synthetic-only-worker-token" }, body: JSON.stringify(body) }));
      if (index === 0) checkWorkerInvocation(start);
      if (!response.ok) throw new Error("synthetic_edge_failed_" + response.status);
      return await response.json();
    }
    const worker = await invoke(0, {});
    if (worker.ok !== true || worker.owner_triage?.dispatched !== 0 ||
        worker.owner_triage?.clarification !== 1) throw new Error("unapproved_dispatch_not_blocked");
    // Only the isolated test explicitly enables the experimental handoff.
    // The deployed Edge handler above has no opt-in.
    const approvedSyntheticTriage = () => processOwnerTriage(
      (name: string, body: Record<string, unknown>) => db.rpc(name, body),
      "fam-agent-worker-v1", { experimentalQwenApproved: true });
    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555562','FAM_CURRENT',
        'Добавь кнопку обратной связи на страницу проекта') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    if ((await approvedSyntheticTriage()).dispatched !== 1) throw new Error("owner_triage_not_dispatched");
    const workerId = "fam-agent-qwen-coder-v1-1001-1";
    const claim = await invoke(1, { action: "claim", worker_id: workerId });
    if (claim.task?.owner_template !== "feedback_button" || "task_instruction" in claim.task) throw new Error("unsafe_claim");
    const task = { worker_id: workerId, task_id: claim.task.id };
    if (!(await invoke(1, { action: "start", ...task })).started) throw new Error("start_failed");
    if (!(await invoke(1, { action: "heartbeat", ...task })).renewed) throw new Error("heartbeat_failed");
    const other = await invoke(1, { action: "heartbeat", ...task, worker_id: "fam-agent-qwen-coder-v1-1002-1" });
    if (other.renewed) throw new Error("foreign_lease_accepted");
    if (!(await invoke(1, { action: "finish", ...task, result_code: "model_no_patch" })).saved) throw new Error("finish_failed");
    const state = await db.query("reset role; select json_build_object('status',status,'attempts',attempt_count) from private.fam_agent_tasks where id=" + literal(task.task_id,"uuid") + ";");
    const result = JSON.parse(state);
    if (result.status !== "blocked" || result.attempts !== 1) throw new Error("unexpected_terminal_state");
    const repeated = await invoke(1, { action: "finish", ...task, result_code: "model_no_patch" });
    if (repeated.saved) throw new Error("duplicate_finish_accepted");

    // Both bridge completion routes must distinguish a requested change
    // from an audit that legitimately found no issue.
    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555561','FAM_CURRENT',
        'Добавь кнопку обратной связи на страницу проекта') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    if ((await approvedSyntheticTriage()).dispatched !== 1) throw new Error("alternate_triage_failed");
    const alternate = await invoke(1, { action: "claim", worker_id: workerId });
    const alternateTask = { worker_id: workerId, task_id: alternate.task.id };
    if (!(await invoke(1, { action: "start", ...alternateTask })).started) throw new Error("alternate_start_failed");
    if (!(await invoke(1, { action: "advance", ...alternateTask, stage: "model_no_patch" })).advanced) throw new Error("alternate_finish_failed");
    const alternateState = JSON.parse(await db.query("reset role; select json_build_object('status',status) from private.fam_agent_tasks where id=" + literal(alternateTask.task_id,"uuid") + ";"));
    if (alternateState.status !== "blocked") throw new Error("alternate_false_completion");

    // Replay the independently checked historical candidate as a synthetic
    // handoff. No GitHub PR or owner approval is created by this test.
    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555556','FAM_CURRENT',
        'Исправь отображение блока объявлений на сайте') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    if ((await approvedSyntheticTriage()).dispatched !== 1) throw new Error("candidate_triage_failed");
    const candidate = await invoke(1, { action: "claim", worker_id: workerId });
    if (candidate.task?.owner_template !== "announcements_display") throw new Error("candidate_claim_failed");
    const candidateTask = { worker_id: workerId, task_id: candidate.task.id };
    if (!(await invoke(1, { action: "start", ...candidateTask })).started) throw new Error("candidate_start_failed");
    const forgedQa = await handlers[1](new Request("http://synthetic.invalid", { method: "POST",
      headers: { "content-type": "application/json", "x-fam-agent-token": "synthetic-only-worker-token" },
      body: JSON.stringify({ action: "advance", ...candidateTask, stage: "qa_passed" }) }));
    if (forgedQa.status !== 403) throw new Error("worker_can_forge_qa");
    if ((await invoke(1, { action: "advance", ...candidateTask, stage: "qa_passed" })).advanced) throw new Error("premature_qa_accepted");
    for (const stage of ["model_generated", "qa_passed"]) {
      if (!(await invoke(1, { action: "advance", ...candidateTask, stage })).advanced) throw new Error("candidate_stage_failed");
    }
    // This is the locally replayed candidate commit, not a published PR.
    const sha = candidateCommit;
    if (!(await invoke(1, { action: "advance", ...candidateTask, stage: "pr_created", pr_number: 4242,
      pr_url: "https://github.com/spartakdubov059/fam-website/pull/4242", commit_sha: sha })).advanced) {
      throw new Error("candidate_pr_record_failed");
    }
    const replay = { action: "advance", ...candidateTask, worker_id: "fam-agent-qwen-coder-v1-1001-2",
      stage: "pr_created", pr_number: 4242, pr_url: "https://github.com/spartakdubov059/fam-website/pull/4242", commit_sha: sha };
    if (!(await invoke(1, replay)).advanced) throw new Error("pr_record_replay_failed");
    if ((await invoke(1, { ...replay, worker_id: "fam-agent-qwen-coder-v1-1002-2" })).advanced ||
        (await invoke(1, { ...replay, commit_sha: "b".repeat(40) })).advanced) {
      throw new Error("foreign_pr_record_replay_accepted");
    }
    const pending = JSON.parse(await db.query("reset role; select json_build_object('status',status,'sha',commit_sha) from private.fam_agent_tasks where id=" + literal(candidateTask.task_id,"uuid") + ";"));
    if (pending.status !== "awaiting_approval" || pending.sha !== sha) throw new Error("candidate_not_awaiting_owner");

    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555557','FAM_CURRENT',
        'Юридическая проверка доступа к внешнему сервису и защиты персональных данных') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    const legal = await invoke(0, {});
    if (legal.owner_triage?.plans !== 1 || legal.owner_triage?.unsaved !== 0) throw new Error("legal_handoff_failed");
    const advice = JSON.parse(await db.query(`select plan->'legal_advisory' from private.fam_owner_request_triage
      where request_id=:'request_id'::uuid;`));
    if (advice.status !== "human_review_pending" || advice.release_authority !== false ||
        JSON.stringify(advice.topics) !== JSON.stringify(["personal_data","access_control","external_processing"])) {
      throw new Error("legal_advisory_invalid");
    }
    const ownerResult = async () => {
      const id = await db.query("select :'request_id'::uuid;");
      const adapter = createOwnerChatAdapter({ ownerRpc: async (name: string, args: {p_request_id: string}) => {
        if (name !== "get_fam_owner_request_triage" || args.p_request_id !== id) throw new Error("unexpected_owner_read");
        try {
          return JSON.parse(await db.query("reset role; set local \"request.jwt.claim.role\"='authenticated';" +
            "set local role authenticated; select coalesce(json_agg(t),'[]'::json) from public.get_fam_owner_request_triage(" +
            literal(id,"uuid") + ") t;"));
        } finally {
          await db.query("reset role; set local \"request.jwt.claim.role\"='service_role'; set local role service_role;");
        }
      }});
      // The adapter is JavaScript and exposes several operation-specific
      // return shapes. Runtime assertions below verify the get_boss_report shape.
      type OwnerReport = {
        ok: boolean;
        release_authorized?: boolean;
        legal_advisory?: {status: string} | null;
        support_review?: {contract_valid: boolean; release_authorized: boolean;
          roles: {role: string; state: string}[]} | null;
        operations_snapshot?: {queued: number} | null;
        security_snapshot?: {observed_at: string; protected_rpc_permissions: boolean; private_tables_rls_enabled: boolean; private_tables_no_client_grants: boolean} | null;
        development_advisory?: {state: string; release_authorized: boolean} | null;
      };
      return await adapter("get_boss_report", {request_id:id}) as unknown as OwnerReport;
    };
    const legalOwner = await ownerResult();
    if (!legalOwner.ok || legalOwner.legal_advisory?.status !== "human_review_pending" ||
        legalOwner.release_authorized !== false) throw new Error("legal_owner_projection_failed");
    if (!legalOwner.support_review?.contract_valid || legalOwner.support_review.release_authorized !== false ||
        legalOwner.support_review.roles[0]?.role !== "safety" ||
        legalOwner.support_review.roles[1]?.state !== "plan_contract_checked") {
      throw new Error("support_owner_projection_failed");
    }
    const deadlineReport = await invoke(1, { action: "staff_deadlines" });
    if (deadlineReport.ok !== true || !Array.isArray(deadlineReport.rows)) throw new Error("deadline_report_failed");
    deadlineOverride = [{ agent_key: "technical", overdue_queued: null, expired_leases: 0 }];
    const invalidDeadline = await handlers[1](new Request("http://synthetic.invalid", { method: "POST",
      headers: { "content-type": "application/json", "x-fam-agent-token": "synthetic-only-worker-token" },
      body: JSON.stringify({ action: "staff_deadlines" }) }));
    if (invalidDeadline.status !== 502 || (await invalidDeadline.json()).error_code !== "invalid_staff_deadlines")
      throw new Error("invalid_deadline_accepted");
    deadlineOverride = null;
    const metricsReport = await invoke(1, { action: "metrics" });
    if (metricsReport.ok !== true || !Array.isArray(metricsReport.metrics)) throw new Error("metrics_report_failed");
    metricsOverride = [{ agent_key: "technical", status: "completed", count: null }];
    const invalidMetrics = await handlers[1](new Request("http://synthetic.invalid", { method: "POST",
      headers: { "content-type": "application/json", "x-fam-agent-token": "synthetic-only-worker-token" },
      body: JSON.stringify({ action: "metrics" }) }));
    if (invalidMetrics.status !== 502 || (await invalidMetrics.json()).error !== "invalid_task_metrics")
      throw new Error("invalid_metrics_accepted");
    metricsOverride = null;
    const handoffReport = await invoke(1, { action: "staff_handoff_evidence" });
    const handoffRoles = handoffReport.rows?.map((row: {role_key: string}) => row.role_key).sort();
    if (handoffReport.ok !== true || JSON.stringify(handoffRoles) !==
        JSON.stringify(["orchestrator","safety","legal","growth","technical","quality","development_qa"].sort()) ||
        handoffReport.rows.some((row: {observed: unknown}) => row.observed !== null)) {
      throw new Error("support_bridge_report_failed");
    }
    const idempotent = await db.query(`select public.complete_fam_owner_legal_advisory(:'request_id'::uuid);`);
    if (idempotent !== "t") throw new Error("legal_advisory_not_idempotent");

    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555558','FAM_CURRENT',
        'Проверь состояние очереди задач') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    loseOwnerResponse = "finish_fam_owner_request_triage";
    const operations = await invoke(0, {});
    if (Number(ownerConfirmations) !== 1) throw new Error("owner_confirmation_missing");
    if (operations.owner_triage?.plans !== 1 || operations.owner_triage?.unsaved !== 0) throw new Error("operations_handoff_failed");
    const evidence = JSON.parse(await db.query(`select json_build_object('snapshot',plan->'operations_snapshot',
      'health',public.get_fam_agent_queue_health()) from private.fam_owner_request_triage where request_id=:'request_id'::uuid;`));
    if (evidence.snapshot?.state !== "observed" || evidence.snapshot.role !== "orchestrator" ||
        Object.entries(evidence.health).some(([key,value]) => evidence.snapshot[key] !== value)) throw new Error("operations_snapshot_mismatch");

    const operationsOwner = await ownerResult();
    if (!operationsOwner.ok || operationsOwner.operations_snapshot?.queued !== evidence.health.queued)
      throw new Error("operations_owner_projection_failed");
    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555559','FAM_CURRENT',
        'Проверь безопасность служебных функций') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    const security = await invoke(0, {});
    if (security.owner_triage?.plans !== 1 || security.owner_triage?.unsaved !== 0) throw new Error("security_handoff_failed");
    const checks = JSON.parse(await db.query(`select plan->'security_snapshot' from private.fam_owner_request_triage where request_id=:'request_id'::uuid;`));
    if (checks.state !== "observed" || checks.protected_rpc_permissions !== true ||
        checks.private_tables_rls_enabled !== true || checks.private_tables_no_client_grants !== true) throw new Error("security_snapshot_failed");

    const securityOwner = await ownerResult();
    if (!securityOwner.ok || !securityOwner.security_snapshot?.observed_at ||
        securityOwner.security_snapshot.protected_rpc_permissions !== true ||
        securityOwner.security_snapshot.private_tables_rls_enabled !== true ||
        securityOwner.security_snapshot.private_tables_no_client_grants !== true) throw new Error("security_owner_projection_failed");
    await db.query(`set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select request_id from public.submit_fam_owner_request('55555555-5555-4555-8555-555555555560','FAM_CURRENT',
        'Предложи варианты улучшения интерфейса') \\gset
      reset role; set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    loseOwnerResponse = "finish_fam_owner_development_advisory";
    const development = await invoke(0, {});
    if (Number(ownerConfirmations) !== 2) throw new Error("advisor_confirmation_missing");
    if (development.owner_triage?.plans !== 1 || development.owner_triage?.unsaved !== 0) throw new Error("development_handoff_failed");
    const developmentAdvice = JSON.parse(await db.query(`select plan->'development_advisory' from private.fam_owner_request_triage where request_id=:'request_id'::uuid;`));
    if (developmentAdvice.state !== "confirmed" || developmentAdvice.release_authority !== false ||
        JSON.stringify(developmentAdvice.proposal_keys) !== JSON.stringify(["review_listing_discovery","review_idea_feedback_loop"])) throw new Error("development_advice_invalid");
    const developmentOwner = await ownerResult();
    if (!developmentOwner.ok || developmentOwner.development_advisory?.state !== "confirmed" ||
        developmentOwner.development_advisory.release_authorized !== false) throw new Error("development_owner_projection_failed");
    // A second authorized synthetic owner still cannot read the first owner's result.
    const foreign = await db.query(`reset role;
      insert into auth.users(id) values ('22222222-2222-4222-8222-222222222222') on conflict do nothing;
      insert into private.fam_owner_authorizations(user_id,enabled) values ('22222222-2222-4222-8222-222222222222',true)
      on conflict (user_id) do update set enabled=true;
      set local "request.jwt.claim.sub"='22222222-2222-4222-8222-222222222222';
      set local "request.jwt.claim.role"='authenticated'; set local role authenticated;
      select count(*) from public.get_fam_owner_request_triage(:'request_id'::uuid);`);
    if (foreign !== "0") throw new Error("foreign_owner_result_exposed");
    await db.query(`reset role; set local "request.jwt.claim.sub"='11111111-1111-4111-8111-111111111111';
      set local "request.jwt.claim.role"='service_role'; set local role service_role;`);
    // A single ambiguous write must not strand the other leased tasks.
    await db.query(`reset role;
      insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,approval_required)
      values ('66666666-6666-4666-8666-666666666661','quality','queue_health_check','Synthetic first','Synthetic test only','queued',false),
             ('66666666-6666-4666-8666-666666666662','quality','queue_health_check','Synthetic second','Synthetic test only','queued',false);
      set local role service_role;`);
    failNextTaskFinish = true;
    const partialStart = workerClaims.length;
    const partialResponse = await handlers[0](new Request("http://synthetic.invalid", { method: "POST",
      headers: { "content-type": "application/json", "x-fam-agent-token": "synthetic-only-worker-token" },
      body: JSON.stringify({ limit: 5 }) }));
    checkWorkerInvocation(partialStart);
    const partial = await partialResponse.json();
    if (partialResponse.status !== 503 || partial.unsaved !== 1 || partial.completed < 1) {
      throw new Error("task_failure_isolation_failed");
    }
    const batch = JSON.parse(await db.query(`reset role;
      select json_build_object('completed',count(*) filter(where status='completed'),
        'leased',count(*) filter(where status='claimed')) from private.fam_agent_tasks
      where id in ('66666666-6666-4666-8666-666666666661','66666666-6666-4666-8666-666666666662');`));
    if (batch.completed !== 1 || batch.leased !== 1) throw new Error("task_failure_lease_state_invalid");
    await db.query(`update private.fam_agent_tasks set lease_expires_at=now()-interval '1 minute'
      where id in ('66666666-6666-4666-8666-666666666661','66666666-6666-4666-8666-666666666662') and status='claimed';
      set local role service_role;`);
    const recovered = await invoke(0, { limit: 5 });
    if (recovered.completed < 1) throw new Error("task_failure_recovery_failed");
    const finalBatch = JSON.parse(await db.query(`reset role;
      select json_build_object('completed',count(*) filter(where status='completed'),
        'retried',count(*) filter(where attempt_count=2)) from private.fam_agent_tasks
      where id in ('66666666-6666-4666-8666-666666666661','66666666-6666-4666-8666-666666666662');`));
    if (finalBatch.completed !== 2 || finalBatch.retried !== 1) throw new Error("task_failure_recovery_state_invalid");
    // Lose the response after SQL has saved the technical result. The actual
    // worker must confirm the same result without adding a second event.
    await db.query(`reset role;
      insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,approval_required)
      values ('66666666-6666-4666-8666-666666666663','technical','system_health_check',
        'Synthetic technical','Synthetic test only','queued',false);
      set local role service_role;`);
    loseTechnicalResponse = true;
    const technicalStart = workerClaims.length;
    const technicalResponse = await handlers[0](new Request("http://synthetic.invalid", { method:"POST",
      headers:{ "content-type":"application/json", "x-fam-agent-token":"synthetic-only-worker-token" },
      body:JSON.stringify({limit:1}) }));
    checkWorkerInvocation(technicalStart);
    const technicalResult = await technicalResponse.json();
    if (technicalResponse.status !== 200 || technicalResult.completed !== 1 || technicalFinishCalls !== 2) {
      throw new Error("technical_confirmation_failed");
    }
    const technicalState = JSON.parse(await db.query(`reset role;
      select json_build_object('completed', (select count(*) from private.fam_agent_tasks
        where id='66666666-6666-4666-8666-666666666663' and status='completed'),
        'observations',(select count(*) from private.fam_technical_health_observation
          where task_id='66666666-6666-4666-8666-666666666663'),
        'events',(select count(*) from private.fam_agent_task_events
          where task_id='66666666-6666-4666-8666-666666666663' and event_type='completed'));`));
    if (technicalState.completed !== 1 || technicalState.observations !== 1 || technicalState.events !== 1) {
      throw new Error("technical_confirmation_duplicated");
    }
    if (workerInvocations.size < 2) {
      throw new Error("worker_invocation_fence_missing");
    }
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(Deno, "serve", descriptor);
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key); else Deno.env.set(key, value);
    }
    await db.close();
  }
});
