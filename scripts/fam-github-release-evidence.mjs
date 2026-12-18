// Read-only GitHub evidence. This does not approve a release or inspect secrets.
import { pathToFileURL } from "node:url";
import { STAFF_REQUIRED_CHECKS } from "./fam-staff-release-readiness.mjs";

const WORKFLOWS = Object.freeze({
  "FAM owner staff integration": "fam-owner-staff-integration.yml",
  "FAM agent governance": "fam-agent-governance.yml",
  "FAM Qwen evidence replay": "fam-qwen-evidence-replay.yml",
  "FAM Qwen attempt fencing SQL": "fam-qwen-attempt-fencing.yml",
  "FAM Development Advisor contract": "fam-development-advisor-contract.yml",
  "FAM Moderator aggregate SQL contract": "fam-moderator-aggregate-contract.yml",
  "Moderation regression tests": "moderation-regression.yml",
  "FAM legal publication source probe": "fam-legal-publication-probe.yml",
});

export function selectReleaseChecks(runs, sha, repository) {
  if (!/^[0-9a-f]{40}$/.test(sha) || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error("invalid_release_target");
  }
  if (!Array.isArray(runs)) throw new Error("invalid_run_list");
  return STAFF_REQUIRED_CHECKS.map(name => {
    const path = ".github/workflows/" + WORKFLOWS[name];
    const matches = runs.filter(run => run?.name === name && run.path === path &&
      run.head_sha === sha && run.repository?.full_name === repository &&
      run.head_repository?.full_name === repository && ["pull_request", "push"].includes(run.event) &&
      Number.isSafeInteger(run.id) && run.id > 0 &&
      Number.isSafeInteger(run.run_number) && run.run_number > 0 &&
      Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
    // A newer failed or running attempt must never be hidden by an older success.
    matches.sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt);
    const latest = matches[0];
    const ambiguous = latest && matches.some((run, i) => i > 0 &&
      run.run_number === latest.run_number && run.run_attempt === latest.run_attempt && run.id !== latest.id);
    return { name, head_sha: sha, status: latest && !ambiguous ? latest.status : "unverified",
      conclusion: latest && !ambiguous ? latest.conclusion : null,
      run_id: latest && !ambiguous ? String(latest.id) : null };
  });
}

export async function collectReleaseChecks({ sha, repository, token, fetchImpl = fetch }) {
  // Validate before constructing a URL or sending credentials.
  selectReleaseChecks([], sha, repository);
  if (!token) throw new Error("github_token_missing");
  const runs = [];
  const ids = new Set();
  let total;
  for (let page = 1; page <= 3; page++) {
    let response;
    try {
      response = await fetchImpl("https://api.github.com/repos/" + repository +
        "/actions/runs?head_sha=" + sha + "&per_page=100&page=" + page, {
        headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(20000),
      });
    } catch { throw new Error("github_runs_unavailable"); }
    if (!response.ok) throw new Error("github_runs_unavailable");
    let data;
    try { data = await response.json(); } catch { throw new Error("invalid_run_list"); }
    if (!Number.isSafeInteger(data.total_count) || data.total_count < 0 ||
        data.total_count > 300 || !Array.isArray(data.workflow_runs) || data.workflow_runs.length > 100 ||
        (total !== undefined && total !== data.total_count)) throw new Error("incomplete_run_list");
    total = data.total_count;
    for (const run of data.workflow_runs) {
      if (!Number.isSafeInteger(run?.id) || run.id < 1 || ids.has(run.id)) throw new Error("incomplete_run_list");
      ids.add(run.id);
      runs.push(run);
    }
    if (runs.length === total) return selectReleaseChecks(runs, sha, repository);
    if (data.workflow_runs.length < 100 || runs.length > total) throw new Error("incomplete_run_list");
  }
  throw new Error("incomplete_run_list");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const checks = await collectReleaseChecks({ sha: process.env.FAM_CANDIDATE_SHA,
      repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN });
    console.log(JSON.stringify({ checks, deployment_authorized: false }, null, 2));
    if (checks.some(check => check.status !== "completed" || check.conclusion !== "success")) process.exitCode = 2;
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
