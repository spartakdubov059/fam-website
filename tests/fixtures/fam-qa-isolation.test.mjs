import test from "node:test";
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { writeFileSync } from "node:fs";

test("proposed-test container has no external network or host credentials", () => {
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  for (const key of ["GH_TOKEN","GITHUB_TOKEN","FAM_AGENT_WORKER_TOKEN","SUPABASE_SECRET_KEY"]) {
    assert.equal(process.env[key], undefined);
  }
  assert.notEqual(process.getuid(), 0);
});

test("checkout is read-only inside proposed-test container", () => {
  assert.throws(() => writeFileSync("/workspace/.fam-qa-isolation-probe", "synthetic"), /EROFS|EACCES/);
});
