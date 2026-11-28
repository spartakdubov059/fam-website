import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function findNewDispatchedRun(runs, { afterRunId, headSha, headBranch }) {
  if (!Array.isArray(runs) ||
      !Number.isSafeInteger(afterRunId) || afterRunId < 0 ||
      typeof headSha !== "string" || !/^[0-9a-f]{40}$/i.test(headSha) ||
      typeof headBranch !== "string" || !/^codex\/fam-run-[1-9][0-9]{0,15}$/.test(headBranch)) {
    throw new Error("Invalid workflow-run lookup input");
  }

  const matchingRuns = runs.filter((run) =>
    Number.isSafeInteger(run?.databaseId) &&
    run.databaseId > afterRunId &&
    run.headSha?.toLowerCase() === headSha.toLowerCase() &&
    run.headBranch === headBranch &&
    run.event === "workflow_dispatch",
  );

  if (matchingRuns.length === 0) return null;
  matchingRuns.sort((left, right) => right.databaseId - left.databaseId);
  return matchingRuns[0].databaseId;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const afterRunId = Number(process.argv[2]);
    const headSha = process.argv[3];
    const headBranch = process.argv[4];
    const runs = JSON.parse(readFileSync(0, "utf8"));
    const runId = findNewDispatchedRun(runs, { afterRunId, headSha, headBranch });
    if (runId !== null) process.stdout.write(`${runId}\n`);
  } catch {
    process.stderr.write("Unable to safely identify the new independent workflow run.\n");
    process.exitCode = 1;
  }
}
