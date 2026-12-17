// Each GitHub workflow attempt owns a distinct lease identity.
export function qwenWorkerIdentity(env = process.env) {
  const run = env.GITHUB_RUN_ID;
  const attempt = env.GITHUB_RUN_ATTEMPT;
  if (typeof run !== "string" || !/^[1-9][0-9]{0,19}$/.test(run) ||
      typeof attempt !== "string" || !/^[1-9][0-9]{0,8}$/.test(attempt)) {
    throw new Error("A valid GitHub run and attempt are required for Qwen leases.");
  }
  return "fam-agent-qwen-coder-v1-" + run + "-" + attempt;
}

// Downstream jobs can be rerun without rerunning the successful claim job.
// Only its recorded attempt may be used, within the same GitHub run.
export function qwenStageIdentity(env = process.env) {
  const current = qwenWorkerIdentity(env);
  const original = env.FAM_CODER_LEASE_ATTEMPT;
  if (original === undefined) return current;
  if (typeof original !== "string" || !/^[1-9][0-9]{0,8}$/.test(original) ||
      Number(original) > Number(env.GITHUB_RUN_ATTEMPT)) {
    throw new Error("Invalid original Qwen lease attempt.");
  }
  return qwenWorkerIdentity({ ...env, GITHUB_RUN_ATTEMPT: original });
}
