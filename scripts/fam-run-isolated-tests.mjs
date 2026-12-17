import { spawnSync } from "node:child_process";
import { isolatedTestCommand } from "./fam-verify-proposed-tests.mjs";

// Fail closed if Docker is unavailable. Never run candidate tests on the host.
try {
  const args = isolatedTestCommand(process.argv.slice(2));
  const result = spawnSync("docker", args, { stdio: "inherit", timeout: 180_000 });
  if (result.error || result.status !== 0) throw new Error("isolated_tests_failed");
} catch {
  console.error("isolated_tests_failed");
  process.exitCode = 1;
}
