import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { syncOwnerPrEvidence } from "../../scripts/fam-owner-pr-sync.mjs";

// This rehearsal is deliberately restricted to the disposable CI database.
// All database writes run in one transaction and are rolled back.
if (process.env.FAM_DISPOSABLE_DB_TEST !== "1" ||
    !["localhost", "127.0.0.1"].includes(process.env.PGHOST) ||
    process.env.PGDATABASE !== "postgres") {
  throw new Error("disposable_database_required");
}

// This candidate was independently replayed by the prerequisite QA job.
 // The GitHub PR and merge below remain synthetic; no remote writes occur.
const head = process.env.FAM_REPLAY_QA_COMMIT || "";
if (process.env.GITHUB_ACTIONS !== "true" ||
    process.env.FAM_REPLAY_QA_SHA !== "3120f561d4c307347433fbd4a278e972c7e9102791691b88e5c99c6a795678df" ||
    head !== "65cbacfd2f3cb4a613210b12a4b0100c3caa422d") throw new Error("independent_replay_evidence_required");
const merge = "b".repeat(40);
const owner = "synthetic-owner", repository = "spartakdubov059/fam-website";
const task = { task_id: "00000000-0000-4000-8000-000000000001", pr_number: 4242, head_sha: head };
const pr = { number: 4242, head: { sha: head }, base: { ref: "main", repo: { full_name: repository } },
  draft: false, merged: true, merge_commit_sha: merge, merged_at: "2026-12-17T12:00:00Z" };
const review = { user: { login: owner }, state: "APPROVED", commit_id: head, submitted_at: "2026-12-17T11:00:00Z" };
const run = { id: 123, head_sha: merge, head_branch: "main", event: "push",
  status: "completed", conclusion: "success", path: ".github/workflows/fam-owner-staff-integration.yml" };
const safety = { ...run, id: 456, path: ".github/workflows/moderation-regression.yml" };
const publication = { ...run, id: 789, path: ".github/workflows/fam-pages-production.yml" };
const publicationJob = { run_id: 789, head_sha: merge, name: "publish", status: "completed", conclusion: "success",
  steps: [{ name: "Confirm deployed main revision on GitHub Pages", conclusion: "success" }] };

const verificationJobs = [
  { run_id: 123, head_sha: merge, name: "synthetic-owner-replay", status: "completed", conclusion: "success",
    steps: [{ name: "Проверки безопасности и маршрутизации", conclusion: "success" },
      { name: "Изолированное воспроизведение очереди", conclusion: "success" }] },
  { run_id: 456, head_sha: merge, name: "Russian content safety tests", status: "completed", conclusion: "success",
    steps: [{ name: "Run moderation tests", conclusion: "success" }] },
];
async function observe({ reviews = [review], runs = [run, safety, publication], pull = pr } = {}) {
  const writes = [];
  const result = await syncOwnerPrEvidence({
    owner, repository,
    bridge: async body => {
      if (body.action === "owner_pr_observations") return { ok: true, rows: [task] };
      writes.push(body);
      return { ok: true, saved: true };
    },
    github: async path => {
      if (path === "/pulls/4242") return pull;
      if (path.includes("/reviews?")) return reviews;
      if (path.includes("/comments?")) return [];
      if (path.includes("/jobs?")) {
        const id = Number(path.match(/\/runs\/(\d+)\//)?.[1]);
        return { jobs: id === 789 ? [publicationJob] : verificationJobs.filter(job => job.run_id === id) };
      }
      const workflow = path.match(/\/actions\/workflows\/([^/]+)\/runs/);
      if (workflow) return { workflow_runs: runs.filter(r => r.path.endsWith("/" + workflow[1])) };
      throw new Error("unexpected_synthetic_endpoint");
    },
  });
  assert.equal(result.unavailable, 0);
  return writes;
}

assert.deepEqual(await observe({ reviews: [{ ...review, commit_id: "c".repeat(40) }] }), []);
assert.deepEqual(await observe({ pull: { ...pr, draft: true } }), []);
assert.deepEqual((await observe({ runs: [run, safety] })).map(x => x.stage), ["owner_approved", "merged"]);
const writes = await observe();
assert.deepEqual(writes.map(x => x.stage), ["owner_approved", "merged", "postmerge_verified"]);

function literal(value) {
  if (value == null) return "null";
  if (typeof value !== "string" || !/^[a-z0-9_]{1,40}$/.test(value)) throw new Error("invalid_synthetic_value");
  return "'" + value + "'";
}
function record(event) {
  const args = [literal(event.stage), literal(event.approval_kind), literal(event.merge_sha),
    literal(event.run_id), literal(event.safety_run_id), literal(event.publication_run_id)];
  return "select 1 / case when public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,:'candidate_head'," +
    args.join(",") + ") then 1 else 0 end;";
}
const sql = `
begin;
update private.fam_owner_authorizations set enabled=true where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
\\echo FAM_REHEARSAL_STAGE_submit
select request_id as request_id from public.submit_fam_owner_request(
  '99999999-9999-4999-8999-999999999999','FAM_CURRENT','Провести аудит доступности интерфейса'
) \\gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
\\echo FAM_REHEARSAL_STAGE_triage_claim
select request_id as claimed_request,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \\gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb);
\\echo FAM_REHEARSAL_STAGE_coder_claim
select id as task_id from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) \\gset
\\echo FAM_REHEARSAL_STAGE_lifecycle
select public.start_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1',1800);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','model_generated',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',4242,
  'https://github.com/spartakdubov059/fam-website/pull/4242',:'candidate_head');
select 1 / case when not public.record_fam_owner_pr_observation(
  :'task_id'::uuid,4242,repeat('c',40),'owner_approved','review',null,null) then 1 else 0 end;
${writes.map(record).join("\n")}
${writes.map(record).join("\n")}
reset role;
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select 1 / case when exists (
  select 1 from public.get_fam_owner_request_triage(:'request_id'::uuid)
  where task_status='completed' and task_result='postmerge_verified' and pr_number=4242
) then 1 else 0 end;
reset role;
select 1 / case when count(*)=3 then 1 else 0 end from private.fam_agent_task_events
where task_id=:'task_id'::uuid and actor='fam-governance-github-evidence-v1';
rollback;
`;
const result = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-v", "candidate_head=" + head], {
  input: sql, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024,
});
if (result.error || result.status !== 0) {
  const stage = (result.stdout || "").match(/FAM_REHEARSAL_STAGE_[a-z_]+/g)?.at(-1) || "unknown";
  throw new Error("disposable_lifecycle_rehearsal_failed at " + stage + ": " + (result.stderr || result.error?.message || "").slice(-1500));
}
console.log("FAM_OWNER_LIFECYCLE_REHEARSAL_PASSED");
