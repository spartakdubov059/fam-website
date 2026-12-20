// Labels fixed before running either search. Paths refer to snapshot c2ba5c4.
// null means the historical target file does not exist in this snapshot.
import { cases as previous } from "./function-search-history.mjs";

export const revision = "c2ba5c4f7763093b99dfcfa9542dcfde181baacd";
export const development = previous.map(c => ({
  id: c.id, pr: c.pr, query: c.query,
  expected: c.id === "h13" ? null : c.path,
}));

export const holdout = [
  { id: "n01", pr: 306, query: "Implement device-specific browser installation instructions and installation banner state handling.", expected: "volna-install.js" },
  { id: "n02", pr: 306, query: "Declare web app installation metadata, display mode and icon entries in the manifest.", expected: "manifest.webmanifest" },
  { id: "n03", pr: 280, query: "Adjust winter carousel navigation styling and reduced motion animation rules.", expected: "fam-holiday.css" },
  { id: "n04", pr: 302, query: "Schedule the daily governance report workflow at 07:00 Moscow time using a cron trigger.", expected: ".github/workflows/fam-agent-governance.yml" },
  { id: "n05", pr: 287, query: "Skip redundant planning inference when a task explicitly names one file and one function.", expected: "scripts/run-local-coder.mjs" },
  { id: "n06", pr: 285, query: "Reject incomplete or contradictory developer result summaries instead of treating them as no patch.", expected: "scripts/fam-agent-bridge.mjs" },
  { id: "n07", pr: 305, query: "Restrict governance fix proposals to the governance implementation and isolated integration tests.", expected: "scripts/validate-local-agent-patch.mjs" },
  { id: "n08", pr: 281, query: "Add the dedicated source context module for explicit single function planning.", expected: null, absent: "scripts/local-model-context.mjs" },
  { id: "n09", pr: 303, query: "Add the new read-only QA role separation preflight script.", expected: null, absent: "scripts/fam-qa-role-preflight.mjs" },
  { id: "n10", pr: 290, query: "Add a new SQL migration to serialize inspector queue admission across distinct signals.", expected: null, absent: "supabase/migrations/20261123195217_fam_inspector_bounded_coder_enqueue.sql" },
  { id: "n11", pr: 284, query: "Add the focused patch module that permits one repair after an invalid exact replacement.", expected: null, absent: "scripts/local-model-focused-patch.mjs" },
];

// Reviewed examples of relevant test files. Other tests remain unverified.
export const testLabels = [
  { file: "scripts/local-model-budget.mjs", tests: ["tests/security/local-model-budget.test.mjs"] },
  { file: "scripts/local-model-http.mjs", tests: ["tests/security/local-model-http.test.mjs"] },
  { file: "scripts/local-model-edit.mjs", tests: ["tests/agent-integration/local-model-edit.test.mjs"] },
  { file: "scripts/fam-agent-bridge.mjs", tests: ["tests/security/fam-agent-bridge.test.mjs"] },
  { file: "scripts/fam-agent-governance.mjs", tests: ["tests/security/fam-agent-governance.test.mjs", "tests/security/fam-governance-bridge.test.mjs"] },
  { file: "scripts/validate-local-agent-patch.mjs", tests: ["tests/security/fam-local-agent.test.mjs"] },
  { file: "fam-holiday.css", tests: ["tests/holiday-preview/ios-optimization.test.cjs"] },
  { file: ".github/workflows/fam-agent-governance.yml", tests: ["tests/security/fam-governance-bridge.test.mjs"] },
];
