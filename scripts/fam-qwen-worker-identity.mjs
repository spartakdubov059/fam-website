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
