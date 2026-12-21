// Real Edge handler and SQL functions; only the HTTP-to-PostgREST transport is substituted.
// The runner must provide a network-isolated synthetic database.
if (Deno.env.get("FAM_DISPOSABLE_DB_TEST") !== "1" || !["localhost","127.0.0.1"].includes(Deno.env.get("PGHOST") ?? "") ||
    Deno.env.get("PGDATABASE") !== "fam_worker_e2e" || Deno.env.get("PGUSER") !== "postgres") throw Error("disposable_database_required");
const repo = Deno.env.get("FAM_TEST_REPO") ?? new URL("../../", import.meta.url).href.replace(/\/$/, "");
const psql = Deno.env.get("FAM_TEST_PSQL") ?? "psql";
const quote = (v: unknown) => v == null ? "null" : "'" + String(v).replaceAll("'", "''") + "'";
const json = (v: unknown) => quote(JSON.stringify(v)) + "::jsonb";
async function query(sql: string) {
  const r = await new Deno.Command(psql, { args: ["-X","-qAt","-v","ON_ERROR_STOP=1","-c",sql],
    stdout:"piped",stderr:"piped" }).output();
  if (!r.success) throw Error("synthetic_sql_failed");
  return new TextDecoder().decode(r.stdout).trim();
}
function statement(name: string, a: Record<string, any>) {
  const args = (...v: string[]) => v.join(",");
  switch (name) {
    case "claim_fam_owner_request_triage":
      return "select coalesce(jsonb_agg(t),'[]') from public.claim_fam_owner_request_triage(" + args(quote(a.p_worker_id),String(a.p_limit),String(a.p_lease_seconds)) + ") t";
    case "finish_fam_owner_request_triage":
      return "select to_json(public.finish_fam_owner_request_triage(" + args(quote(a.p_request_id)+"::uuid",quote(a.p_worker_id),quote(a.p_lease_token)+"::uuid",quote(a.p_status),json(a.p_plan)) + "))";
    case "get_fam_development_advisor_snapshots":
      return "select coalesce(jsonb_agg(t),'[]') from public.get_fam_development_advisor_snapshots(7) t";
    case "finish_fam_owner_development_advisory":
      return "select to_json(public.finish_fam_owner_development_advisory(" + args(quote(a.p_request_id)+"::uuid",quote(a.p_worker_id),quote(a.p_lease_token)+"::uuid",json(a.p_plan),json(a.p_evidence)) + "))";
    case "process_fam_owner_support_handoffs":
      return "select to_json(public.process_fam_owner_support_handoffs(" + Number(a.p_limit) + "))";
    case "claim_fam_agent_tasks":
      return "select coalesce(jsonb_agg(t),'[]') from public.claim_fam_agent_tasks(" + args(quote(a.p_worker_id),String(a.p_limit),String(a.p_lease_seconds)) + ") t";
    case "get_fam_agent_queue_health":
      return "select public.get_fam_agent_queue_health()";
    case "finish_fam_agent_task":
      return "select to_json(public.finish_fam_agent_task(" + args(quote(a.p_task_id)+"::uuid",quote(a.p_worker_id),quote(a.p_status),quote(a.p_summary)) + "))";
    case "get_fam_staff_handoff_evidence":
      return "select coalesce(jsonb_agg(t),'[]') from public.get_fam_staff_handoff_evidence() t";
    case "record_fam_worker_execution":
      return "select to_json(public.record_fam_worker_execution(" + quote(a.p_outcome) + "))";
    default: throw Error("unexpected_rpc");
  }
}
function check(ok: unknown, code: string) { if (!ok) throw Error(code); }
await query("insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111'); " +
  "insert into private.fam_owner_authorizations(user_id,enabled) values ('11111111-1111-4111-8111-111111111111',true);");
const { createOwnerTaskIntakeHandler } = await import(repo + "/supabase/functions/fam-owner-task-intake/handler.mjs");
const ownerToken = "synthetic-owner-token-0000000000";
const intake = createOwnerTaskIntakeHandler({
  env: { SUPABASE_URL: "http://synthetic.invalid", SUPABASE_ANON_KEY: "synthetic-public" },
  fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
    check(String(input)==="http://synthetic.invalid/rest/v1/rpc/submit_fam_owner_request","unexpected_intake_rpc");
    const headers=new Headers(init?.headers);
    check(headers.get("apikey")==="synthetic-public","invalid_public_key");
    if (headers.get("authorization") !== "Bearer " + ownerToken) return Response.json({}, {status:401});
    const a=JSON.parse(String(init?.body));
    const sql="set \"request.jwt.claim.sub\"='11111111-1111-4111-8111-111111111111'; " +
      "set \"request.jwt.claim.role\"='authenticated'; set role authenticated; " +
      "select coalesce(jsonb_agg(t),'[]') from public.submit_fam_owner_request(" +
      [quote(a.p_idempotency_key)+"::uuid",quote(a.p_scope),quote(a.p_request_text)].join(",") + ") t";
    try { return Response.json(JSON.parse(await query(sql))); }
    catch { return Response.json({code:"synthetic_sql_failed"},{status:500}); }
  },
});
const ids: string[] = [];
const origin="https://spartakdubov059.github.io";
function intakeRequest(text:string, key:string, token=ownerToken, requestOrigin=origin) {
  return new Request("http://synthetic.invalid",{method:"POST",headers:{origin:requestOrigin,
    authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify({request_text:text,scope:"FAM_CURRENT",idempotency_key:key,privacy_confirmed:true})});
}
const phrases=["Покажи состояние штаба","Проверь юридический регламент","Оцени интерфейс платформы",
  "Проверь безопасность очереди","Проведи аудит доступности"];
for (const phrase of phrases) {
  const key=crypto.randomUUID();
  const res=await intake(intakeRequest(phrase,key));
  const body=await res.json();
  check(res.status===202 && body.ok && typeof body.request_id==="string","intake_failed_"+res.status+"_"+body.error);
  ids.push(body.request_id);
  const duplicate=await intake(intakeRequest(phrase,key));
  const dup=await duplicate.json();
  check(duplicate.status===200 && dup.duplicate && dup.request_id===body.request_id,"intake_duplicate_failed");
}
check((await intake(intakeRequest(phrases[0],crypto.randomUUID(),"synthetic-invalid-token-000000"))).status===403,"intake_auth_failed");
check((await intake(intakeRequest(phrases[0],crypto.randomUUID(),ownerToken,"https://invalid.example"))).status===403,"intake_origin_failed");
// Four additional synthetic owners exercise the public summary threshold.
for (let n=1;n<=4;n++) {
  const id="00000000-0000-4000-8000-00000000000"+n;
  await query("insert into auth.users(id) values ("+quote(id)+"); " +
    "insert into private.fam_owner_authorizations(user_id,enabled) values ("+quote(id)+",true)");
  for (const phrase of phrases.slice(0,4)) {
    await query("set \"request.jwt.claim.sub\"="+quote(id)+"; set \"request.jwt.claim.role\"='authenticated'; " +
      "set role authenticated; select request_id from public.submit_fam_owner_request("+
      quote(crypto.randomUUID())+"::uuid,'FAM_CURRENT',"+quote(phrase)+")");
  }
}
await query("insert into private.fam_agent_tasks(agent_key,task_type,title,description,approval_required) values " +
  "('quality','queue_health_check','Synthetic queue check','Synthetic isolated queue check',false)");
Deno.env.set("SUPABASE_URL","http://synthetic.invalid");
Deno.env.set("SUPABASE_SECRET_KEYS","synthetic-only");
Deno.env.set("FAM_AGENT_WORKER_TOKEN","synthetic-worker-only");
let handler: ((r:Request)=>Promise<Response>) | undefined;
const descriptor=Object.getOwnPropertyDescriptor(Deno,"serve")!;
Object.defineProperty(Deno,"serve",{configurable:true,writable:true,value:(h:typeof handler)=>{handler=h;}});
const calls: string[]=[];
globalThis.fetch=async (input,init) => {
  const m=String(input).match(/^http:\/\/synthetic\.invalid\/rest\/v1\/rpc\/([a-z_]+)$/);
  if (!m) throw Error("unexpected_network");
  const name=m[1]; calls.push(name);
  try {
    const sql=statement(name,JSON.parse(String(init?.body)));
    const value=await query("set \"request.jwt.claim.role\"='service_role'; set role service_role; " + sql);
    return Response.json(JSON.parse(value || "null"));
  } catch { return Response.json({code:"synthetic_rpc_failed"}, {status:400}); }
};
await import(repo + "/supabase/functions/fam-agent-worker/index.ts");
Object.defineProperty(Deno,"serve",descriptor);
for (let i=0;i<9;i++) {
  const res=await handler!(new Request("http://synthetic.invalid",{method:"POST",
    headers:{"x-fam-agent-token":"synthetic-worker-only","content-type":"application/json"},body:'{"limit":1}'}));
  const body=await res.json();
  check(res.status===200 && body.ok===true,"worker_failed_"+i+"_"+JSON.stringify({
    triage:body.owner_triage?.unsaved,support:body.support_unavailable,queue:body.queue_unavailable,last:calls.at(-1)}));
}
const rows=JSON.parse(await query("select jsonb_agg(jsonb_build_object('status',status,'lead',plan->>'lead_role'," +
  "'reason',plan->>'reason_code','support',plan ? 'support_review')) from private.fam_owner_request_triage where request_id in (" +
  ids.map(id=>quote(id)+"::uuid").join(",") + ")"));
check(rows.length===5 && rows.filter((r:any)=>r.status==="plan_ready" && r.support).length===4 &&
  rows.some((r:any)=>r.status==="needs_clarification" && r.reason==="qwen_approval_required"),"handoff_mismatch");
check(await query("select count(*) from private.fam_agent_tasks where title='Synthetic queue check' and status='completed'")==="1","queue_task_not_completed");
check(await query("select count(*) from private.fam_owner_support_reviews")==="20","support_not_persisted");
Deno.env.set("FAM_AGENT_WORKER_TOKEN","synthetic-worker-only");
let bridge: ((r:Request)=>Promise<Response>) | undefined;
Object.defineProperty(Deno,"serve",{configurable:true,writable:true,value:(h:typeof bridge)=>{bridge=h;}});
await import(repo + "/supabase/functions/fam-agent-coder-bridge/index.ts");
Object.defineProperty(Deno,"serve",descriptor);
const { fetchStaffHandoffs }=await import(repo + "/scripts/fam-staff-deadlines.mjs");
const handoffs=await fetchStaffHandoffs({url:"https://synthetic.invalid/bridge",token:"synthetic-worker-only",
  fetchImpl:async (input,init)=>await bridge!(new Request(input,init))});
for (const k of ["orchestrator","safety","legal","growth","quality"]) {
  check(handoffs[k]===true,"handoff_missing_"+k);
}
check(handoffs.technical===null,"unobserved_technical_reported");
// A real leased technical task must publish its bounded observation before it appears.
const workerId="fam-agent-worker-v1-"+crypto.randomUUID();
await query("insert into private.fam_agent_tasks(agent_key,task_type,title,description,approval_required) values "+
  "('technical','system_health_check','Synthetic health observation','Isolated technical check',false)");
const taskId=await query("set \"request.jwt.claim.role\"='service_role'; set role service_role; "+
  "select id from public.claim_fam_agent_tasks("+quote(workerId)+",1,120)");
check(/^[0-9a-f-]{36}$/.test(taskId),"technical_claim_failed");
const recorded=await query("set role service_role; select public.record_fam_technical_health_observation("+
  quote(taskId)+"::uuid,"+quote(workerId)+",true,array[]::text[])");
check(recorded==="t","technical_observation_failed");
for (const id of ["11111111-1111-4111-8111-111111111111", ...[1,2,3,4].map(n=>"00000000-0000-4000-8000-00000000000"+n)]) {
  await query("set \"request.jwt.claim.sub\"="+quote(id)+"; set \"request.jwt.claim.role\"='authenticated'; "+
    "set role authenticated; select request_id from public.submit_fam_owner_request("+
    quote(crypto.randomUUID())+"::uuid,'FAM_CURRENT','Проверь ошибку очереди')");
}
for (let i=0;i<3;i++) {
  const response=await handler!(new Request("http://synthetic.invalid",{method:"POST",
    headers:{"x-fam-agent-token":"synthetic-worker-only","content-type":"application/json"},body:'{"limit":1}'}));
  check(response.status===200 && (await response.json()).ok===true,"technical_worker_failed");
}

const withTechnical=await fetchStaffHandoffs({url:"https://synthetic.invalid/bridge",token:"synthetic-worker-only",
  fetchImpl:async (input,init)=>await bridge!(new Request(input,init))});
check(withTechnical.technical===true,"technical_observation_missing");

const { summarizeStaffCoverage, makeReport }=await import(repo + "/scripts/fam-agent-governance.mjs");
const coverage=summarizeStaffCoverage({staffHandoffs:handoffs});
check(coverage.length===9 && coverage.find((r:any)=>r.key==="qa")?.status==="partial" &&
  coverage.find((r:any)=>r.key==="legal")?.status==="evidence_found" &&
  coverage.find((r:any)=>r.key==="qwen")?.status==="no_data","coverage_misrepresented");
const report=makeReport({staffCoverage:coverage});
check(report.includes("предварительный разбор") || report.includes("предварительный"),"report_missing_legal");
check(calls.includes("record_fam_worker_execution") && calls.includes("finish_fam_agent_task"),"execution_not_recorded");
console.log(JSON.stringify({success:true,scope:"synthetic_real_edge_sql_transport_shim",owner_requests:26,report_roles_observed:6,report_roles_total:9,intake_idempotency:true,intake_auth_origin_guard:true,
  plans_with_support:4,qwen_approval_gate:true,queue_task_completed:true,worker_heartbeat_recorded:true}));
