// Fixed examples. Holdout cases are scored only after the first batch.
export const cases = [
  { id: "c1", split: "dev", role: "code", query: "Find the function that adds punctuation spacing to listing descriptions while preserving decimal commas.", expected: "normalizeDescriptionForEditor" },
  { id: "c2", split: "dev", role: "code", query: "Find the function that converts a timestamp into relative minutes, hours or days.", expected: "timeAgo" },
  { id: "c3", split: "dev", role: "code", query: "Find the function that maps listing photo review statuses to display labels.", expected: "listingPhotoStatusText" },
  { id: "c4", split: "holdout", role: "code", query: "Find the function that builds a prefilled listing description template from title and price.", expected: "makeDescriptionTemplate" },
  { id: "c5", split: "holdout", role: "code", query: "Find the function that formats numeric listing prices in Russian rubles.", expected: "formatListingPrice" },
  { id: "t1", split: "dev", role: "test", query: "Choose the test for rejecting invented source paths and nonmatching quoted lines in model evidence.", expected: "tests/security/local-model-evidence.test.mjs" },
  { id: "t2", split: "dev", role: "test", query: "Choose the test for shared request count and elapsed deadline limits.", expected: "tests/security/local-model-budget.test.mjs" },
  { id: "t3", split: "dev", role: "test", query: "Choose the test for repairing old and new unified diff hunk line counts.", expected: "tests/security/local-model-patch.test.mjs" },
  { id: "t4", split: "holdout", role: "test", query: "Choose the test for parsing JSON surrounded by model reasoning and markdown fences.", expected: "tests/security/local-model-json.test.mjs" },
  { id: "t5", split: "holdout", role: "test", query: "Choose the test for an absolute HTTP timeout even when the response keeps streaming.", expected: "tests/security/local-model-http.test.mjs" },
  { id: "e1", split: "dev", role: "error", query: "A test ran. Expected Цена 3,14 руб. but actual Цена 3, 14 руб.", expected: "logic" },
  { id: "e2", split: "dev", role: "error", query: "Unterminated string in JSON at position 844.", expected: "format" },
  { id: "e3", split: "dev", role: "error", query: "Local inference timed out after 7 minutes.", expected: "timeout" },
  { id: "e4", split: "holdout", role: "error", query: "Edit must contain distinct, bounded before and after text. No valid change was applied.", expected: "application" },
  { id: "e5", split: "holdout", role: "error", query: "The same rejected edit was returned again after feedback.", expected: "repeat" },
];
