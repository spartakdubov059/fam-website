import { runIsolatedTests } from "./fam-verify-proposed-tests.mjs";

// Fail closed if Docker is unavailable. Never run candidate tests on the host.
try {
  if (!runIsolatedTests(process.argv.slice(2))) throw new Error("isolated_tests_failed");
} catch {
  console.error("isolated_tests_failed");
  process.exitCode = 1;
}
