import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SHA = /^[0-9a-f]{40}$/;

// A retry may reuse only the exact independently tested tree and its original
// base. Never force-push, reopen, edit, or approve an existing PR.
export function verifyExistingBranch({ commit, parents, tree, expectedTree, base }) {
  if (![commit, tree, expectedTree, base].every(v => typeof v === "string" && SHA.test(v)) ||
      tree !== expectedTree || !Array.isArray(parents) || parents.length !== 1 || parents[0] !== base) {
    throw new Error("existing_branch_mismatch");
  }
  return commit;
}

export function existingDraftPr({ pulls, repository, branch, head }) {
  if (!Array.isArray(pulls) || pulls.length >= 100 || !SHA.test(head) ||
      typeof repository !== "string" || !/^codex\/fam-run-[1-9][0-9]{0,19}$/.test(branch)) {
    throw new Error("invalid_pr_lookup");
  }
  const matches = pulls.filter(p => p?.head?.repo?.full_name === repository && p.head.ref === branch);
  if (!matches.length) return null;
  if (matches.length !== 1) throw new Error("ambiguous_pr");
  const p = matches[0];
  if (p.state !== "open" || p.draft !== true || p.base?.ref !== "main" ||
      p.base?.repo?.full_name !== repository || p.head.sha !== head ||
      !Number.isSafeInteger(p.number) || p.number < 1 || p.number > 99999999 ||
      p.html_url !== "https://github.com/" + repository + "/pull/" + p.number) {
    throw new Error("existing_pr_mismatch");
  }
  return p.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === "verify-branch") {
    verifyExistingBranch({ commit: process.env.FAM_PR_HEAD, parents: (process.env.FAM_PR_PARENTS || "").split(" ").filter(Boolean),
      tree: process.env.FAM_PR_TREE, expectedTree: process.env.FAM_QA_TREE, base: process.env.FAM_PR_BASE });
    process.exit(0);
  }
  const pulls = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const url = existingDraftPr({ pulls, repository: process.env.GITHUB_REPOSITORY,
    branch: process.env.FAM_PR_BRANCH, head: process.env.FAM_PR_HEAD });
  if (url) console.log(url);
}
