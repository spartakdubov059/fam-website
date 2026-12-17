import test from "node:test";
import assert from "node:assert/strict";
import { validateStaffDeadlines, fetchStaffDeadlines, formatStaffDeadlines } from "../../scripts/fam-staff-deadlines.mjs";
const row = { agent_key: "technical", overdue_queued: 2, expired_leases: 1 };
test("only fixed aggregate fields are accepted", () => {
  assert.deepEqual(validateStaffDeadlines([row]), [row]);
  for (const rows of [[row, row], [{ ...row, task_text: "private" }], [{ ...row, expired_leases: -1 }],
    [{ ...row, agent_key: "unknown" }]]) assert.throws(() => validateStaffDeadlines(rows));
  assert.match(formatStaffDeadlines([row]), /истёкшие аренды 1/);
  assert.match(formatStaffDeadlines(null), /недоступны/);
});
test("bridge failures remain unavailable", async () => {
  const request = { url: "https://bridge.example", token: "synthetic-token" };
  assert.deepEqual(await fetchStaffDeadlines({ ...request, fetchImpl: async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "staff_deadlines" });
    return Response.json({ ok: true, rows: [row] });
  } }), [row]);
  await assert.rejects(fetchStaffDeadlines({ ...request, fetchImpl: async () => Response.json({ ok: false }) }));
});
