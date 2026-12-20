// Historical requests paraphrased from the linked PRs. Labels were fixed before
// evaluation against revision 7644b8e5680b12c3c5268d264c1f7fe80d982404.
// Never pass labels or PR metadata to the model.
export const cases = [
  { id: "h01", pr: 295, query: "Find where a timestamp is converted to relative minutes, hours or days and fix handling of the Unix epoch.", path: "index.html", name: "timeAgo" },
  { id: "h02", pr: 300, query: "Find the helper that maps listing photo review statuses to user-facing labels, including manual review and failed uploads.", path: "index.html", name: "listingPhotoStatusText" },
  { id: "h03", pr: 314, query: "Find the editor description formatter that inserts spaces after punctuation and must preserve decimal commas between digits.", path: "index.html", name: "normalizeDescriptionForEditor" },
  { id: "h04", pr: 309, query: "Find the shared budget helper that limits the number of model requests and total elapsed time across stages.", path: "scripts/local-model-budget.mjs", name: "createRequestBudget" },
  { id: "h05", pr: 309, query: "Find the HTTP JSON request helper that enforces an absolute deadline even if a response keeps streaming.", path: "scripts/local-model-http.mjs", name: "postJson" },
  { id: "h06", pr: 298, query: "Find the scheduled report lookup that searches open issues across a bounded number of pages.", path: "scripts/fam-agent-governance.mjs", name: "listOpenIssues" },
  { id: "h07", pr: 288, query: "Find where the local coder sends a request to the model with the required JSON schema and token limit.", path: "scripts/run-local-coder.mjs", name: "askModel" },
  { id: "h08", pr: 321, query: "Find the helper that applies a before and after text replacement only when the original fragment occurs exactly once.", path: "scripts/local-model-edit.mjs", name: "applyExactEdit" },
  { id: "h09", pr: 321, query: "Find the helper that turns a proposed exact text replacement into a Git diff in a temporary directory.", path: "scripts/local-model-edit.mjs", name: "editToDiff" },
  { id: "h10", pr: 321, query: "Find the focused edit flow that replaces one specified unique source line using a model response.", path: "scripts/local-model-edit.mjs", name: "generateAnchoredEdit" },
  { id: "h11", pr: 321, query: "Find the edit loop that rejects repeated model edits and feeds verification diagnostics into a bounded retry.", path: "scripts/local-model-edit.mjs", name: "generateExactEdit" },
  { id: "h12", pr: 314, query: "Update only the Content Security Policy script checksum in the Netlify configuration for the changed inline script.", path: "netlify.toml", name: null },
  { id: "h13", pr: 297, query: "Limit the SQL recovery update for exhausted leases to 25 locked candidates using SKIP LOCKED.", path: "supabase/migrations/20261218015000_fam_worker_audited_recovery.sql", name: null },
  { id: "h14", pr: 279, query: "Update the vector artwork file for the seasonal banner illustration.", path: "design/volna/figma.svg", name: null },
];
