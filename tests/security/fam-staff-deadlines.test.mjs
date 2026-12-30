import test from "node:test";
import assert from "node:assert/strict";
import { validateStaffHandoffs, fetchStaffHandoffs } from "../../scripts/fam-staff-deadlines.mjs";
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

test("staff handoffs suppress small samples and reject extra data", async () => {
  const rows = ["orchestrator", "safety", "legal", "growth"].map(role_key => ({ role_key, observed: null }));
  rows[2].observed = true;
  assert.deepEqual(validateStaffHandoffs(rows), { technical:null,quality:null,development_qa:null,orchestrator: null, safety: null, legal: true, growth: null });
  const extended=[...rows,{role_key:"technical",observed:true},{role_key:"quality",observed:true}];
  assert.equal(validateStaffHandoffs(extended).quality,true);
  const negative = rows.map(r => r.role_key === "safety" ? { ...r, observed:false } : r);
  assert.equal(validateStaffHandoffs(negative).safety, false);
  assert.equal(validateStaffHandoffs([...extended,{role_key:"development_qa",observed:true}]).development_qa,true);
  assert.throws(()=>validateStaffHandoffs([...rows,{role_key:"technical",observed:true},{role_key:"development_qa",observed:true}]));
  assert.throws(()=>validateStaffHandoffs([...rows,{role_key:"technical",observed:true}]));
  for (const bad of [rows.slice(1), [...rows.slice(0, 3), rows[0]],
    rows.map((r, i) => i ? r : { ...r, observed: false }),
    rows.map((r, i) => i ? r : { ...r, request_text: "synthetic private" })]) {
    assert.throws(() => validateStaffHandoffs(bad));
  }
  const result = await fetchStaffHandoffs({ url: "https://bridge.example", token: "synthetic-token",
    fetchImpl: async (_, options) => {
      assert.deepEqual(JSON.parse(options.body), { action: "staff_handoff_evidence" });
      return Response.json({ ok: true, rows });
    } });
  assert.equal(result.legal, true);
});

test("Boss distinguishes preliminary legal handoffs from legal approval", async () => {
  const { summarizeStaffCoverage } = await import("../../scripts/fam-agent-governance.mjs");
  const legal = options => summarizeStaffCoverage(options).find(row => row.key === "legal");
  assert.equal(legal({ staffHandoffs: { legal: null } }).status, "no_data");
  const observed = legal({ staffHandoffs: { legal: true } });
  assert.equal(observed.status, "evidence_found");
  assert.match(observed.detail, /требуется решение человека/);
  const qa=summarizeStaffCoverage({staffHandoffs:{quality:true}}).find(row=>row.key==="qa");
  assert.equal(qa.status,"partial");
  assert.match(qa.detail,/независимая QA кода/);
  const advisory=summarizeStaffCoverage({staffHandoffs:{development_qa:true}}).find(row=>row.key==="qa");
  assert.equal(advisory.status,"no_data");
  assert.match(advisory.detail,/QA кода учитывается отдельно/);
  const inspector=summarizeStaffCoverage({staffHandoffs:{safety:false}}).find(row=>row.key==="inspector");
  assert.equal(inspector.status,"evidence_found");
  assert.match(inspector.detail,/отрицательный результат/);
});
