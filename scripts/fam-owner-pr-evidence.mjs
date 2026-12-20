// Evidence is read from GitHub by the trusted governance job. No model output,
// raw comments, or user content is sent to the database.
const SHA = /^[0-9a-f]{40}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
const login = value => String(value || "").toLowerCase();

export function evaluateOwnerPrEvidence({ task, pr, reviews, comments, reviewsComplete = false, commentsComplete = false, runs, verificationJobs = [], publicationJobs = [], owner, repository }) {
  if (!task || !Number.isSafeInteger(task.pr_number) || task.pr_number < 1 || task.pr_number > 99999999 ||
      !SHA.test(task.head_sha || "") || !owner || !repository || !pr ||
      pr.number !== task.pr_number || pr.head?.sha !== task.head_sha ||
      pr.base?.ref !== "main" || login(pr.base?.repo?.full_name) !== login(repository) ||
      typeof pr.draft !== "boolean" || !Array.isArray(reviews) || !Array.isArray(comments) ||
      reviews.length > 300 || comments.length > 300 ||
      (reviews.length >= 100 && !reviewsComplete) || (comments.length >= 100 && !commentsComplete)) return [];
  // The reviews API reports the original submission time after dismissal,
  // not the dismissal time. A later-looking comment cannot establish that
  // approval survived dismissal. Require a new head for unambiguous evidence.
  if (reviews.some(review => login(review?.user?.login) === login(owner) &&
      review.state === "DISMISSED" && (!SHA.test(review.commit_id || "") || review.commit_id === task.head_sha))) return [];
  const decisions = [];
  for (const review of reviews) {
    if (login(review?.user?.login) !== login(owner) ||
        !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) continue;
    const at = Date.parse(review.submitted_at || "");
    if (Number.isFinite(at)) decisions.push({
      at, kind: "review", approved: review.state === "DISMISSED" || review.commit_id !== task.head_sha ? null :
        review.state === "APPROVED",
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
  if (!decisions.length) {
    return pr.state === "closed" && pr.merged === false ? [{ stage: "pr_closed" }] : [];
  }
  decisions.sort((a, b) => a.at - b.at);
  // Ambiguous simultaneous decisions fail closed.
  const latest = decisions.at(-1);
  if (pr.state === "closed" && pr.merged === false && latest.approved !== false) {
    return [{ stage: "pr_closed" }];
  }
  if (decisions.some(d => d.at === latest.at && d.approved !== latest.approved)) return [];
  if (latest.approved === null) return [];
  if (pr.merged === true) {
    const mergedAt = Date.parse(pr.merged_at || "");
    if (!Number.isFinite(mergedAt) || latest.at > mergedAt) return [];
  }
  if (!latest.approved) return pr.merged === true ? [] : [{ stage: "owner_rejected", approval_kind: latest.kind }];
  // Owners can reject a draft immediately. Approval still requires a ready PR.
  if (pr.draft !== false) return [];
  const events = [{ stage: "owner_approved", approval_kind: latest.kind }];
  if (pr.merged !== true || !SHA.test(pr.merge_commit_sha || "")) return events;
  events.push({ stage: "merged", merge_sha: pr.merge_commit_sha });
  // Both independent suites must succeed on the exact merge commit. A
  // moderation-only success cannot verify the agent lifecycle or SQL.
  function latestSuccessful(path) {
    if (!Array.isArray(runs)) return null;
    const matches = runs.filter(run => RUN.test(String(run?.id || "")) &&
      run.head_sha === pr.merge_commit_sha && run.head_branch === "main" &&
      run.event === "push" && run.path === path);
    matches.sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : BigInt(a.id) < BigInt(b.id) ? 1 : 0);
    const latest = matches[0];
    return latest?.status === "completed" && latest.conclusion === "success" ? latest : null;
  }
  const integration = latestSuccessful(".github/workflows/fam-owner-staff-integration.yml");
  const safety = latestSuccessful(".github/workflows/moderation-regression.yml");
  const publication = latestSuccessful(".github/workflows/fam-pages-production.yml");
  // A successful disabled-notice job does not mean a site was published.
  const verifiedJob = (run, name, steps) => run && Array.isArray(verificationJobs) && verificationJobs.some(job =>
    String(job.run_id) === String(run.id) && job.head_sha === pr.merge_commit_sha && job.name === name &&
    job.status === "completed" && job.conclusion === "success" && Array.isArray(job.steps) &&
    steps.every(name => job.steps.some(step => step.name === name && step.conclusion === "success")));
  const integrated = verifiedJob(integration, "synthetic-owner-replay", [
    "Проверки безопасности и маршрутизации", "Изолированное воспроизведение очереди",
  ]);
  const safetyVerified = verifiedJob(safety, "Russian content safety tests", ["Run moderation tests"]);
  const published = publication && Array.isArray(publicationJobs) && publicationJobs.some(job =>
    String(job.run_id) === String(publication.id) && job.head_sha === pr.merge_commit_sha &&
    job.name === "publish" && job.status === "completed" && job.conclusion === "success" &&
    Array.isArray(job.steps) && job.steps.some(step =>
      step.name === "Confirm deployed main revision on GitHub Pages" && step.conclusion === "success"));
  if (integrated && safetyVerified && published) events.push({ stage: "postmerge_verified", merge_sha: pr.merge_commit_sha,
    run_id: String(integration.id), safety_run_id: String(safety.id), publication_run_id: String(publication.id) });
  return events;
}
