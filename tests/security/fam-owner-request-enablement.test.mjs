import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

 test("owner inbox bootstrap requires an existing explicit UUID and cannot re-enable disabled access", async () => {
  const sql = await readFile(new URL("../../docs/sql/fam-owner-request-inbox-enable.sql", import.meta.url), "utf8");
  const guide = await readFile(new URL("../../docs/FAM_OWNER_REQUEST_ENABLEMENT.md", import.meta.url), "utf8");
  const workflow = await readFile(new URL("../../.github/workflows/fam-owner-staff-integration.yml", import.meta.url), "utf8");
  assert.match(sql, /REPLACE_WITH_OWNER_AUTH_USER_UUID/);
  assert.match(sql, /from auth\.users as u where u\.id = v_owner_user_id/i);
  assert.match(sql, /insert into private\.fam_owner_authorizations\(user_id, enabled\)/i);
  assert.match(sql, /on conflict \(user_id\) do nothing/i);
  assert.doesNotMatch(sql, /update\s+private\.fam_owner_authorizations|auth\.admin|service_role key/i);
  assert.match(workflow, /fam-owner-request-inbox-enable\.sql/);
  assert.match(workflow, /fam-owner-request-enablement-assert\.sql/);
  assert.match(workflow, /fam-owner-request-enablement-disabled-assert\.sql/);
  assert.match(workflow, /11111111-1111-4111-8111-111111111111/);
  assert.match(guide, /после отдельного решения о публикации/i);
  assert.match(guide, /не присылайте UUID в чат/i);
  assert.match(guide, /ничего не включает автоматически/i);
});
