import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
test("scheduled digest rehearsal uses the exact historical scheduler body", () => {
  const historical=read("supabase/migrations/20261110170529_route_daily_operational_report_to_orchestrator.sql");
  const fixture=read("tests/sql/fam-scheduled-staff-digest-assert.sql");
  const body=historical.match(/create or replace function private\.refresh_and_enqueue_fam_agent_daily_digest\(\)[\s\S]*?\$function\$;/)?.[0];
  assert.ok(body && fixture.includes(body));
});
