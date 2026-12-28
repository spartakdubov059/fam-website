import test from "node:test";
import assert from "node:assert/strict";
import { validateDeadlineRows } from "../../supabase/functions/_shared/fam-staff-deadline-validation.mjs";
const row = { agent_key: "technical", overdue_queued: 2, expired_leases: 0 };
test("accepts bounded numeric aggregates and an empty queue", () => {
  assert.deepEqual(validateDeadlineRows([row]), [row]);
  assert.deepEqual(validateDeadlineRows([]), []);
});
test("rejects ambiguous counters instead of reporting a false zero", () => {
  for (const value of [null, undefined, false, true, "", "0", "2", -1, 0.1, 10_000_001, NaN, Infinity]) {
    assert.equal(validateDeadlineRows([{ ...row, overdue_queued: value }]), null);
    assert.equal(validateDeadlineRows([{ ...row, expired_leases: value }]), null);
  }
  for (const rows of [[row, row], [{ ...row, extra: "private" }], [{ ...row, agent_key: "other" }], null]) {
    assert.equal(validateDeadlineRows(rows), null);
  }
});
