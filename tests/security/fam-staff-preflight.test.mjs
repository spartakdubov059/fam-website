import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const sql = read("docs/sql/fam-staff-before-migration-check.sql");
const lifecycle = read("supabase/migrations/20261123001553_fam_qwen_lease_and_lifecycle.sql");
const claim = read("supabase/migrations/20261123202252_fam_qwen_retry_scope_and_stale_queue.sql");

test("preflight fingerprints match the recorded pre-staff migration sources", () => {
  const rows = [...sql.matchAll(/\('public\.([a-z_]+)\([^']*\)','([a-f0-9]{32})'\)/g)];
  assert.equal(rows.length, 5);
  for (const [, name, expected] of rows) {
    const source = name === "claim_fam_agent_coder_tasks" ? claim : lifecycle;
    const match = source.match(new RegExp("create\\s+or\\s+replace\\s+function\\s+public\\." + name +
      "\\s*\\([\\s\\S]*?\\bas\\s+(\\$[a-z_]*\\$)([\\s\\S]*?)\\1", "i"));
    assert.ok(match, name);
    assert.equal(createHash("md5").update(match[2]).digest("hex"), expected, name);
  }
});

test("preflight only reads catalog metadata and checks role boundaries", () => {
  const statement = sql.replace(/^--.*$/gm, "");
  assert.doesNotMatch(statement, /\b(insert|update|delete|alter|drop|create|grant|revoke|execute)\s+(?!as\b)/i);
  assert.match(statement, /has_function_privilege\('authenticated'/);
  assert.match(statement, /has_function_privilege\('anon'/);
  assert.match(statement, /has_function_privilege\('service_role'/);
});
