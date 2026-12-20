import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
test("historical grant review is read-only and binds the existing identity guard", () => {
  const sql = read("../../docs/sql/fam-profile-grant-review.sql");
  const migration = read("../../supabase/migrations/20261116215913_harden_profile_identity_trigger.sql");
  const body = /as\s+(\$\w*\$)([\s\S]*?)\1/i.exec(migration)?.[2];
  assert.ok(body);
  assert.ok(sql.includes(createHash("md5").update(body).digest("hex")));
  assert.doesNotMatch(sql.replace(/^--.*$/gm, "").replace(/'(?:''|[^'])*'/g, ""), /\b(?:grant|revoke|alter|insert|delete|update|create|drop)\b/i);
  assert.match(sql, /has_column_privilege/);
  assert.match(sql, /pg_policy/);
});
