import { buildFileSearch, searchFiles, relatedTests } from "./staff-file-search.mjs";

const args = process.argv.slice(2);
const two = args[0] === "--two";
if (two) args.shift();
const query = args.join(" ").trim();
if (!query || query.length > 1000) {
  console.error("Usage: node scripts/staff-find-files.mjs [--two] <task description>");
  process.exitCode = 1;
} else {
  const index = buildFileSearch();
  const files = searchFiles(query, index).slice(0, two ? 2 : 1);
  console.log(JSON.stringify({
    status: files.length ? "suggestions" : "uncertain", experimental: true,
    files, tests: relatedTests(files, index),
  }, null, 2));
}
