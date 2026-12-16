import { readFileSync, appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Only fixed codes leave the generation job. Never export model text.
export function classifyCoderOutcome(summary) {
  if (!summary || typeof summary !== "object" || typeof summary.patch_available !== "boolean") return "invalid";
  if (summary.finding_status === "issue_found" && summary.patch_available) return "patch_prepared";
  if (summary.patch_available) return "invalid";
  if (summary.finding_status === "no_issue") return "no_issue";
  if (summary.finding_status === "blocked") return "blocked";
  if (summary.finding_status === "needs_research" || summary.finding_status === "issue_found") return "needs_research";
  return "invalid";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , summaryPath, outputPath] = process.argv;
  if (!summaryPath || !outputPath) throw new Error("Missing outcome paths");
  const code = classifyCoderOutcome(JSON.parse(readFileSync(summaryPath, "utf8")));
  appendFileSync(outputPath, "code=" + code + "\n");
}
