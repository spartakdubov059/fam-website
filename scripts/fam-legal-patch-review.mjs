import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildLegalConsultation, MAX_LEGAL_CHANGED_FILES } from "./fam-legal-consultation.mjs";
import { isLegalTaskKey } from "./fam-legal-task-preflight.mjs";

// Screen the actual staged candidate, not the model's description of it.
// Paths stay local. The public marker cannot authorize a release.
export function reviewLegalPatch({ revision, tree, paths, taskKey }) {
  if (!isLegalTaskKey(taskKey) || !/^[0-9a-f]{40}$/.test(tree || "") || !Array.isArray(paths) ||
      paths.length < 1 || paths.length > MAX_LEGAL_CHANGED_FILES ||
      paths.some(path => typeof path !== "string" || !path || path.startsWith("/") ||
        path.includes("..") || /[\x00-\x1f\x7f]/.test(path))) {
    throw new Error("invalid_legal_patch_evidence");
  }
  const result = buildLegalConsultation({
    scope: "FAM_CURRENT", branch: "main", revision, changedFiles: paths, taskKey,
  });
  return {
    schema_version: 1, revision, candidate_tree: tree,
    status: result.status, risk_categories: result.risk_categories,
    source_verification: result.source_verification.status,
    human_review_required: result.human_review_required, release_authority: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const git = args => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1024 * 1024 }).trim();
  const revision = git(["rev-parse", "HEAD"]);
  const tree = git(["write-tree"]);
  const paths = execFileSync("git", ["diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD"],
    { encoding: "utf8", maxBuffer: 1024 * 1024 }).split("\0").filter(Boolean);
  const result = reviewLegalPatch({ revision, tree, paths, taskKey: process.env.FAM_TASK_KEY });
  if (!process.env.GITHUB_STEP_SUMMARY || !process.env.GITHUB_OUTPUT) throw new Error("missing_step_output");
  appendFileSync(process.env.GITHUB_OUTPUT, "candidate_tree=" + result.candidate_tree + "\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "\n### Предварительная проверка Юриста\n" +
    "- Базовая ревизия: `" + result.revision + "`\n" +
    "- Дерево кандидата: `" + result.candidate_tree + "`\n" +
    "- Статус: `" + result.status + "`\n" +
    "- Категории: " + (result.risk_categories.join(", ") || "сигналы не найдены") + "\n" +
    "- Источники права не проверены. Решение о публикации не выдаётся.\n");
}
