// Evidence is read from GitHub by the trusted governance job. No model output,
// raw comments, or user content is sent to the database.
const SHA = /^[0-9a-f]{40}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
const login = value => String(value || "").toLowerCase();

export function evaluateOwnerPrEvidence({ task, pr, reviews, comments, runs, owner, repository }) {
  if (!task || !Number.isSafeInteger(task.pr_number) || task.pr_number < 1 || task.pr_number > 99999999 ||
      !SHA.test(task.head_sha || "") || !owner || !repository || !pr ||
      pr.number !== task.pr_number || pr.head?.sha !== task.head_sha ||
      pr.base?.ref !== "main" || login(pr.base?.repo?.full_name) !== login(repository) ||
      pr.draft !== false || !Array.isArray(reviews) || !Array.isArray(comments) ||
      reviews.length >= 100 || comments.length >= 100) return [];
  const decisions = [];
  for (const review of reviews) {
    if (login(review?.user?.login) !== login(owner) ||
        !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) continue;
    const at = Date.parse(review.submitted_at || "");
    if (Number.isFinite(at)) decisions.push({
      at, kind: "review", approved: review.state === "DISMISSED" ? null :
        review.state === "APPROVED" ? (review.commit_id === task.head_sha ? true : null) : false,
    });
  }
  for (const comment of comments) {
    if (login(comment?.user?.login) !== login(owner) || typeof comment.body !== "string") continue;
    const match = comment.body.trim().match(/^FAM-OWNER-(APPROVED|REJECTED)\s+([0-9a-f]{40})$/i);
    const at = Date.parse(comment.updated_at || comment.created_at || "");
    if (match && match[2].toLowerCase() === task.head_sha && Number.isFinite(at)) {
      decisions.push({ at, kind: "owner_comment", approved: match[1].toUpperCase() === "APPROVED" });
    }
  }
  if (!decisions.length) return [];
  decisions.sort((a, b) => a.at - b.at);
  // Ambiguous simultaneous decisions fail closed.
  const latest = decisions.at(-1);
  if (decisions.some(d => d.at === latest.at && d.approved !== latest.approved)) return [];
  if (latest.approved === null) return [];
  if (pr.merged === true) {
    const mergedAt = Date.parse(pr.merged_at || "");
    if (!Number.isFinite(mergedAt) || latest.at > mergedAt) return [];
  }
  if (!latest.approved) return pr.merged === true ? [] : [{ stage: "owner_rejected", approval_kind: latest.kind }];
  const events = [{ stage: "owner_approved", approval_kind: latest.kind }];
  if (pr.merged !== true || !SHA.test(pr.merge_commit_sha || "")) return events;
  events.push({ stage: "merged", merge_sha: pr.merge_commit_sha });
  const verified = Array.isArray(runs) ? runs.find(run =>
    RUN.test(String(run?.id || "")) && run.head_sha === pr.merge_commit_sha &&
    run.head_branch === "main" && run.event === "push" && run.status === "completed" &&
    run.conclusion === "success" && run.path === ".github/workflows/moderation-regression.yml"
  ) : null;
  if (verified) events.push({ stage: "postmerge_verified", merge_sha: pr.merge_commit_sha, run_id: String(verified.id) });
  return events;
}
