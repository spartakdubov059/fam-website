// Second holdout, frozen before the file-type experiment.
export const fresh = [
  { id: "v01", pr: 240, query: "Fix invalid notification dates in the inline HTML script.", status: "suggestion", expected: "index.html" },
  { id: "v02", pr: 246, query: "Require exact source evidence in the local coder runner.", status: "suggestion", expected: "scripts/run-local-coder.mjs" },
  { id: "v03", pr: 254, query: "Update the carousel banner markup in the HTML page.", status: "suggestion", expected: "index.html" },
  { id: "v04", pr: 249, query: "Fix the developer result mapping in the agent bridge.", status: "suggestion", expected: "scripts/fam-agent-bridge.mjs" },
  { id: "v05", pr: 243, query: "Update governance documentation to link the autonomous organization charter.", status: "suggestion", expected: "docs/FAM_AGENT_GOVERNANCE.md" },
  { id: "v06", pr: 244, query: "Restore the llama-server library in the local coder GitHub workflow.", status: "suggestion", expected: ".github/workflows/fam-codex-developer.yml" },
  { id: "v07", pr: 255, query: "Add a SQL migration to release intake capacity after triage.", status: "absent", expected: null, absent: "supabase/migrations/20261204100000_fam_owner_request_active_capacity.sql" },
  { id: "v08", pr: 251, query: "Add a SQL migration restricting council visibility to owned events.", status: "absent", expected: null, absent: "supabase/migrations/20261203150000_limit_council_event_applicant_visibility.sql" },
  { id: "v09", pr: 257, query: "Add a new owner intake policy module.", status: "absent", expected: null, absent: "supabase/functions/fam-owner-task-intake/policy.mjs" },
  { id: "v10", pr: 256, query: "Add a separate inspector workflow failure script.", status: "absent", expected: null, absent: "scripts/fam-inspector-workflow-failure.mjs" },
  { id: "v11", pr: 248, query: "Add the private owner intake HTML page owner-tasks.html.", status: "absent", expected: null, absent: "owner-tasks.html" },
  { id: "v12", pr: 253, query: "Add a SQL replay test for request idempotency and status isolation.", status: "absent", expected: null, absent: "tests/sql/fam-owner-triage-replay.sql" },
  { id: "v13", pr: 250, query: "Integrate owner intake and deterministic triage across workflows, scripts and documentation.", status: "manual", expected: null },
  { id: "v14", pr: 252, query: "Update the Russian staging parity inventory, cost review and legal recommendation handoff.", status: "manual", expected: null },
];
