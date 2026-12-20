import { readFileSync, appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Only fixed codes leave the generation job. Never export model text.
export function classifyCoderOutcome(summary) {
  if (!summary || typeof summary !== "object" || summary.schema_version !== 1 ||
      typeof summary.patch_available !== "boolean") return "invalid";
  const { finding_status: finding, patch_available: patch, outcome, verification_status: verification } = summary;
  if (patch) {
    return finding === "issue_found" && outcome === "patch_prepared" &&
      verification === "pending" && summary.problem_found === true ? "patch_prepared" : "invalid";
  }
  if (verification !== "not_run_no_patch") return "invalid";
  if (finding === "no_issue" && outcome === "no_issue" && summary.problem_found === false) return "no_issue";
  if (finding === "blocked" && outcome === "blocked" && summary.problem_found === false) return "blocked";
  if (["needs_research", "issue_found"].includes(finding) && outcome === "needs_research") return "needs_research";
  return "invalid";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , summaryPath, outputPath] = process.argv;
  if (!summaryPath || !outputPath) throw new Error("Missing outcome paths");
  const code = classifyCoderOutcome(JSON.parse(readFileSync(summaryPath, "utf8")));
  appendFileSync(outputPath, "code=" + code + "\n");
}
