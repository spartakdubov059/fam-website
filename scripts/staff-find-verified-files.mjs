import { buildGuardedSearch, guardedSearch, guardedRelatedTests } from "./staff-verified-file-search.mjs";

const query = process.argv.slice(2).join(" ").trim();
if (!query || query.length > 1000) {
  console.error("Usage: node scripts/staff-find-verified-files.mjs <task description>");
  process.exitCode = 1;
} else {
  const index = buildGuardedSearch();
  const result = guardedSearch(query, index);
  console.log(JSON.stringify({ experimental: true, ...result,
    tests: guardedRelatedTests(result.files, index) }, null, 2));
}
