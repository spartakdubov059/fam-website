// Read-only post-deployment check. Never print tokens, response bodies or URLs.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { validateQueueHealthResponse } from "./fam-governance-bridge.mjs";

const BRIDGE = "https://tfacqpljrvfpcrhdovbu.supabase.co/functions/v1/fam-agent-coder-bridge";

/**
 * @param {{workerToken?: string, qaToken?: string, fetchImpl?: typeof fetch}} [options]
 */
export async function checkBridgeRoles({ workerToken, qaToken, fetchImpl = fetch } = {}) {
  if (typeof workerToken !== "string" || workerToken.length < 12 ||
      typeof qaToken !== "string" || qaToken.length < 12 || workerToken === qaToken) {
    throw new Error("role_secrets_missing_or_not_distinct");
  }
  async function health(token) {
    return await fetchImpl(BRIDGE, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
      body: JSON.stringify({ action: "health" }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  }
  const worker = await health(workerToken);
  if (!worker.ok || worker.status !== 200) throw new Error("worker_health_unverified");
  validateQueueHealthResponse(await worker.json());
  // A valid QA credential is authenticated but cannot read worker health.
  // An old bridge or a mismatched credential must not pass this check.
  const qa = await health(qaToken);
  if (qa.status !== 403) throw new Error("qa_role_separation_unverified");
  const denial = await qa.json();
  if (denial?.ok !== false || denial?.error_code !== "role_not_authorized") {
    throw new Error("qa_role_separation_unverified");
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await checkBridgeRoles({
      workerToken: process.env.FAM_AGENT_WORKER_TOKEN,
      qaToken: process.env.FAM_AGENT_QA_TOKEN,
    });
    console.log("Bridge worker and QA role separation verified.");
  } catch {
    console.error("Bridge role preflight failed. Check both secret configurations and deployed bridge version.");
    process.exitCode = 1;
  }
}
