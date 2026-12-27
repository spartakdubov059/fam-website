import { evaluateOwnerPrEvidence } from "./fam-owner-pr-evidence.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUN_ID = /^[1-9][0-9]{0,19}$/;
const SHA = /^[0-9a-f]{40}$/;
function validTask(row) {
  return row && Object.keys(row).length === 3 && UUID.test(row.task_id || "") &&
    Number.isSafeInteger(row.pr_number) && row.pr_number > 0 && row.pr_number <= 99999999 &&
    SHA.test(row.head_sha || "");
}

// GitHub returns at most 100 records per page. Never infer an owner's latest
// decision from a partial list. Bound requests even for unusually busy PRs.
async function completeDecisionList(github, path) {
  const rows = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await github(path + "?per_page=100&page=" + page);
    if (!Array.isArray(batch) || batch.length > 100) throw new Error("invalid_decision_page");
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
  throw new Error("incomplete_decision_list");
}

/** Only fixed codes cross the bridge. GitHub text and task descriptions never do. */
export async function syncOwnerPrEvidence({ bridge, github, owner, repository }) {
  const counts = { checked: 0, recorded: 0, unavailable: 0 };
  const response = await bridge({ action: "owner_pr_observations" });
  if (response?.ok !== true || !Array.isArray(response.rows) || response.rows.length > 20 ||
      response.rows.some(row => !validTask(row))) throw new Error("invalid_owner_observations");
  let next = 0;
  async function processTask(task) {
    counts.checked++;
    try {
      const pr = await github("/pulls/" + task.pr_number);
      // A changed head or an unexpected repository cannot confirm the tracked
      // revision. Surface this to the Boss instead of silently reporting success.
      if (typeof pr?.draft !== "boolean" || pr.number !== task.pr_number ||
          !SHA.test(pr.head?.sha || "") || pr.base?.ref !== "main" ||
          typeof pr.base?.repo?.full_name !== "string" ||
          pr.base.repo.full_name.toLowerCase() !== String(repository || "").toLowerCase()) {
        counts.unavailable++;
        return;
      }
      if (pr.head.sha !== task.head_sha) {
        // Never adopt the new head or reuse its old QA/owner approval.
        const result = await bridge({
          action: "record_owner_pr_observation", ...task, stage: "revision_changed",
          approval_kind: null, merge_sha: null, run_id: null, safety_run_id: null, publication_run_id: null,
        });
        if (result?.ok !== true || result.saved !== true) throw new Error("observation_not_saved");
        counts.recorded++;
        return;
      }
      const [reviews, comments] = await Promise.all([
        completeDecisionList(github, "/pulls/" + task.pr_number + "/reviews"),
        completeDecisionList(github, "/issues/" + task.pr_number + "/comments"),
      ]);
      let runs = [], verificationJobs = [], publicationJobs = [];
      if (pr.merged === true && SHA.test(pr.merge_commit_sha || "")) {
        try {
          const results = await Promise.all([
            "fam-owner-staff-integration.yml", "moderation-regression.yml", "fam-pages-production.yml",
          ].map(workflow => github("/actions/workflows/" + workflow + "/runs?event=push&head_sha=" +
            pr.merge_commit_sha + "&per_page=100")));
          runs = results.flatMap(result => Array.isArray(result?.workflow_runs) && result.workflow_runs.length < 100
            ? result.workflow_runs : []);
          const publications = runs.filter(run => run.path === ".github/workflows/fam-pages-production.yml" &&
            run.head_sha === pr.merge_commit_sha && run.head_branch === "main" && run.event === "push" &&
            RUN_ID.test(String(run.id))).sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
          // A successful workflow can contain skipped jobs. Require the actual
          // integration and safety steps on the same merge revision as well.
          const requiredPaths = [".github/workflows/fam-owner-staff-integration.yml", ".github/workflows/moderation-regression.yml"];
          for (const path of requiredPaths) {
            const latest = runs.filter(run => run.path === path && run.head_sha === pr.merge_commit_sha &&
              run.head_branch === "main" && run.event === "push" && RUN_ID.test(String(run.id)))
              .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : BigInt(a.id) < BigInt(b.id) ? 1 : 0);
            if (latest[0]?.status !== "completed" || latest[0]?.conclusion !== "success") continue;
            const jobs = await github("/actions/runs/" + latest[0].id + "/jobs?per_page=100");
            if (Array.isArray(jobs?.jobs) && jobs.jobs.length < 100) verificationJobs.push(...jobs.jobs);
          }
          if (publications.length) {
            const jobs = await github("/actions/runs/" + publications[0].id + "/jobs?per_page=100");
            if (Array.isArray(jobs?.jobs) && jobs.jobs.length < 100) publicationJobs = jobs.jobs;
          }
        } catch {
          counts.unavailable++;
        }
      }
      const events = evaluateOwnerPrEvidence({ task: { ...task, head_sha: task.head_sha }, pr, reviews, comments,
        reviewsComplete: true, commentsComplete: true, runs, verificationJobs, publicationJobs, owner, repository });
      for (const event of events) {
        const result = await bridge({
          action: "record_owner_pr_observation", ...task, stage: event.stage,
          approval_kind: event.approval_kind ?? null, merge_sha: event.merge_sha ?? null, run_id: event.run_id ?? null,
          safety_run_id: event.safety_run_id ?? null, publication_run_id: event.publication_run_id ?? null,
        });
        if (result?.ok !== true || result.saved !== true) throw new Error("observation_not_saved");
        counts.recorded++;
      }
    } catch {
      counts.unavailable++;
    }
  }
  // Bound concurrent GitHub requests while keeping a slow API within the job limit.
  await Promise.all(Array.from({ length: Math.min(4, response.rows.length) }, async () => {
    while (next < response.rows.length) {
      const task = response.rows[next++];
      await processTask(task);
    }
  }));
  return counts;
}
