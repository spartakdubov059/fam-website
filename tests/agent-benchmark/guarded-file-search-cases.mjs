// Fixed before implementation. Calibration includes previously inspected examples.
import { development, holdout } from "./file-search-cases.mjs";
export const revision = "c2ba5c4f7763093b99dfcfa9542dcfde181baacd";
export const calibration = [...development, ...holdout].map(c => ({
  id: c.id, query: c.query, expected: c.expected, status: c.expected ? "suggestion" : "abstain",
}));

// Unseen during tuning. Each target is a historical PR file or a deliberately
// multi-file task. Missing paths are checked against the fixed snapshot.
export const fresh = [
  { id: "f01", pr: 266, query: "Fix the Netlify release packaging allowlist for winter theme assets.", status: "suggestion", expected: "scripts/build-fam-netlify-release.mjs" },
  { id: "f02", pr: 268, query: "Adjust winter carousel arrow and garland styling without changing the slide behavior.", status: "suggestion", expected: "fam-holiday.css" },
  { id: "f03", pr: 269, query: "Keep the explicit fam-host pages parameter from redirecting the browser away.", status: "suggestion", expected: "index.html" },
  { id: "f04", pr: 272, query: "Adapt the winter snow particle count to viewport and device capability.", status: "suggestion", expected: "fam-holiday.js" },
  { id: "f05", pr: 274, query: "Fix Pages post-deploy verification so preview-only files are excluded from synchronization checks.", status: "suggestion", expected: "scripts/check-fam-domain-sync.mjs" },
  { id: "f06", pr: 275, query: "Give each GitHub Pages deployment retry a unique artifact name in the workflow.", status: "suggestion", expected: ".github/workflows/fam-pages-production.yml" },
  { id: "f07", pr: 259, query: "Show evidence coverage for the nine roles in the daily governance report.", status: "suggestion", expected: "scripts/fam-agent-governance.mjs" },
  { id: "f08", pr: 276, query: "Add the new migration supabase/migrations/20261215120000_fam_qwen_cross_run_lease_recovery.sql for cross-run lease recovery.", status: "absent", expected: null, absent: "supabase/migrations/20261215120000_fam_qwen_cross_run_lease_recovery.sql" },
  { id: "f09", pr: 277, query: "Add a dedicated module for bounded verified technical memory of the local coder.", status: "absent", expected: null, absent: "scripts/fam-qwen-technical-memory.mjs" },
  { id: "f10", pr: 263, query: "Create a new migration to minimize retention of completed request source text.", status: "absent", expected: null, absent: "supabase/migrations/20261204140449_fam_owner_request_source_text_retention.sql" },
  { id: "f11", pr: 271, query: "Update the public address consistently across canonical tags, crawler directives and sitemap.", status: "manual", expected: null },
  { id: "f12", pr: 273, query: "Prepare approved Pages publishing after merge, including workflow and release documentation.", status: "manual", expected: null },
];

// Verified import chains, independently read from the snapshot before evaluation.
export const testLabels = [
  { file: "scripts/fam-release-bundle.mjs", direct: ["tests/security/fam-pages-release.test.mjs"],
    indirect: ["tests/security/fam-netlify-release.test.mjs"] },
  { file: "scripts/fam-governance-bridge.mjs", direct: ["tests/security/fam-governance-bridge.test.mjs"],
    indirect: ["tests/security/fam-agent-governance.test.mjs"] },
  { file: "scripts/fam-integration-coordinator.mjs", direct: ["tests/security/fam-integration-coordinator.test.mjs"],
    indirect: ["tests/security/fam-agent-governance.test.mjs"] },
  { file: "scripts/local-model-budget.mjs", direct: ["tests/security/local-model-budget.test.mjs"], indirect: [] },
  { file: "scripts/fam-agent-report.mjs", direct: ["tests/security/fam-agent-report.test.mjs"], indirect: [] },
];
