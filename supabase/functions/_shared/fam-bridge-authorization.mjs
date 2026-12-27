// Owner decisions must come from the trusted GitHub observer.
export function bridgeActionAuthority(body) {
  if (["owner_pr_observations", "record_owner_pr_observation"].includes(body?.action)) return "governance";
  if (body?.action === "retry_qa" ||
      (body?.action === "advance" && ["qa_passed", "qa_failed", "pr_created"].includes(body.stage))) return "qa";
  return "worker";
}

export function authorizeBridgeAction(body, credentials) {
  const authority = bridgeActionAuthority(body);
  if (authority === "governance") return credentials.governanceAuthenticated && credentials.distinctGovernanceToken;
  if (authority === "qa") return credentials.qaAuthenticated && credentials.distinctQaToken;
  return credentials.workerAuthenticated;
}
