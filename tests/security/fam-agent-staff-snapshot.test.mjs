import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { areInspectorSourcesComplete, buildCoderStaffSignals, buildInspectorStaffSignal, buildStaffSnapshot, renderStaffSnapshot } from "../../scripts/fam-agent-staff-snapshot.mjs";
import { makeReport } from "../../scripts/fam-agent-governance.mjs";

test("staff snapshot always includes the nine approved roles and marks missing telemetry", () => {
  const rows = buildStaffSnapshot({ qwen: { state: "confirmed", evidence_count: 2, detail: "2 runs" } });
  assert.equal(rows.length, 9);
  assert.equal(rows.find((row) => row.key === "qwen").state, "confirmed");
  assert.ok(rows.filter((row) => row.key !== "qwen").every((row) => row.state === "no_data"));
  assert.match(renderStaffSnapshot({}), /отсутствие данных не считается успехом/);
});

test("snapshot rejects invented statuses, unsafe counters and untrusted formatting", () => {
  const report = renderStaffSnapshot({
    legal: { state: "approved", evidence_count: -1, detail: "\n<unsafe>" },
  });
  assert.match(report, /Юрист \(LEGAL\).*нет подтверждённых данных/);
  assert.match(report, /Подтверждённый источник результатов не подключён/);
  assert.doesNotMatch(report, /<unsafe>/);
  assert.doesNotMatch(report, /approved/);
});

test("snapshot rejects states whose evidence count is missing or contradictory", () => {
  const rows = buildStaffSnapshot({
    arbiter: { state: "confirmed", evidence_count: 0, detail: "PR conflicts checked" },
    qwen: { state: "confirmed", evidence_count: 1, detail: "one run" },
    inspector: { state: "checked_no_signal", evidence_count: 2, detail: "no errors" },
    legal: { state: "no_data", evidence_count: 4, detail: "legal check passed" },
    qa: { state: "checked_no_signal", evidence_count: 0, detail: "no patch to test" },
    integrator: { state: "confirmed", evidence_count: 10_000_001, detail: "too many" },
  });
  for (const key of ["arbiter", "inspector", "legal", "integrator"]) {
    const row = rows.find((item) => item.key === key);
    assert.equal(row.state, "no_data");
    assert.equal(row.evidence_count, 0);
    assert.match(row.detail, /счётчиком событий/);
  }
  assert.doesNotMatch(JSON.stringify(rows), /PR conflicts|no errors|legal check passed|too many/);
  assert.equal(rows.find((row) => row.key === "qwen").state, "confirmed");
  assert.equal(rows.find((row) => row.key === "qa").state, "checked_no_signal");
});

test("INSPECTOR reports no signal only when every required source was checked", () => {
  const completeSources = {
    pullEvidenceComplete: true,
    deploymentAuditAvailable: true,
    queueLink: "connected",
    coderRunsComplete: true,
  };
  assert.equal(areInspectorSourcesComplete(completeSources), true);
  for (const missing of [
    { pullEvidenceComplete: false },
    { deploymentAuditAvailable: false },
    { queueLink: "unavailable" },
    { coderRunsComplete: false },
  ]) {
    assert.equal(areInspectorSourcesComplete({ ...completeSources, ...missing }), false);
  }
  assert.deepEqual(buildInspectorStaffSignal({ warnings: [], sourcesComplete: false }), {
    state: "no_data",
    evidence_count: 0,
    detail: "проверка неполная: часть обязательных контрольных источников недоступна",
  });
  assert.deepEqual(buildInspectorStaffSignal({ warnings: [], sourcesComplete: true }), {
    state: "checked_no_signal",
    evidence_count: 0,
    detail: "все обязательные контрольные источники доступны; предупреждений нет",
  });
  assert.deepEqual(buildInspectorStaffSignal({ warnings: [{ code: "queue_unavailable" }], sourcesComplete: false }), {
    state: "confirmed",
    evidence_count: 1,
    detail: "обнаружены подтверждённые предупреждения, но часть контрольных источников недоступна",
  });
});

test("Qwen and QA staff signals fail closed on incomplete run data and pending patch QA", () => {
  const incomplete = buildCoderStaffSignals({ runs: 3, model_generated: 1, qa_passed: 0 }, false);
  assert.equal(incomplete.qwen.state, "no_data");
  assert.equal(incomplete.qa.state, "no_data");
  assert.match(incomplete.qwen.detail, /загружен не полностью/);

  const pendingQa = buildCoderStaffSignals({
    runs: 3, model_generated: 2, qa_passed: 1, qa_failed: 0, qa_unconfirmed: 1,
    model_result_unconfirmed: 0,
  }, true);
  assert.equal(pendingQa.qwen.state, "confirmed");
  assert.equal(pendingQa.qa.state, "partial_data");
  assert.equal(pendingQa.qa.evidence_count, 1);
  assert.match(pendingQa.qa.detail, /пройдена для 1 patch, завершилась ошибкой для 0, ожидает результата для 1/);

  const mixedQa = buildCoderStaffSignals({
    runs: 4, model_generated: 3, qa_passed: 1, qa_failed: 2, qa_unconfirmed: 0,
    model_result_unconfirmed: 0,
  }, true);
  assert.equal(mixedQa.qa.state, "confirmed");
  assert.equal(mixedQa.qa.evidence_count, 3);
  assert.match(mixedQa.qa.detail, /пройдена для 1 patch и отклонила 2/);

  const noPatch = buildCoderStaffSignals({
    runs: 2, model_generated: 0, qa_passed: 0, qa_failed: 0, qa_unconfirmed: 0,
    model_result_unconfirmed: 0,
  }, true);
  assert.equal(noPatch.qwen.state, "confirmed");
  assert.equal(noPatch.qa.state, "checked_no_signal");
  assert.match(noPatch.qa.detail, /нет patch, требующих/);

  const inconsistent = buildCoderStaffSignals({
    runs: 2, model_generated: 0, qa_passed: 1, qa_failed: 0, qa_unconfirmed: 0,
    model_result_unconfirmed: 0,
  }, true);
  assert.equal(inconsistent.qa.state, "no_data");
  assert.match(inconsistent.qa.detail, /проверку согласованности/);

  const unknownModelResult = buildCoderStaffSignals({
    runs: 2, model_generated: 0, qa_passed: 0, qa_failed: 0, qa_unconfirmed: 0,
    model_result_unconfirmed: 1,
  }, true);
  assert.equal(unknownModelResult.qa.state, "partial_data");
  assert.equal(unknownModelResult.qa.evidence_count, 0);
  assert.match(unknownModelResult.qa.detail, /результат модели не подтверждён/);

  const impossibleModelCount = buildCoderStaffSignals({
    runs: 1, model_generated: 0, qa_passed: 0, qa_failed: 0, qa_unconfirmed: 0,
    model_result_unconfirmed: 2,
  }, true);
  assert.equal(impossibleModelCount.qa.state, "no_data");
  assert.match(impossibleModelCount.qa.detail, /счётчики генерации и QA не прошли проверку/);
});

test("staff snapshot keeps partial aggregate work distinct from no signal", () => {
  const rows = buildStaffSnapshot({ development_advisor: {
    state: "partial_data", evidence_count: 0, detail: "часть агрегатов отсутствует или скрыта",
  } });
  const advisor = rows.find((row) => row.key === "development_advisor");
  assert.equal(advisor.state, "partial_data");
  assert.equal(advisor.evidence_count, 0);
  const report = renderStaffSnapshot({ development_advisor: { state: "partial_data", evidence_count: 0 } });
  assert.match(report, /\*\*Советник по развитию\*\* — срез неполный или остаются незавершённые результаты/);
  assert.doesNotMatch(report, /\*\*Советник по развитию\*\* — срез неполный или остаются незавершённые результаты; событий:/);
});

test("QA snapshot keeps confirmed review outcomes visible while other patches remain unresolved", () => {
  const rows = buildStaffSnapshot({ qa: {
    state: "partial_data", evidence_count: 1,
    detail: "QA пройдена для 1 patch, завершилась ошибкой для 0, ожидает результата для 1",
  } });
  const qa = rows.find((row) => row.key === "qa");
  assert.equal(qa.state, "partial_data");
  assert.equal(qa.evidence_count, 1);
  const report = renderStaffSnapshot({ qa: {
    state: "partial_data", evidence_count: 1, detail: "QA пройдена для 1 patch, ожидает результата для 1",
  } });
  assert.match(report, /Испытатель \(QA\).*срез неполный или остаются незавершённые результаты; проверок с итогом: 1/);
  assert.equal(buildStaffSnapshot({ arbiter: { state: "partial_data", evidence_count: 1 } })
    .find((row) => row.key === "arbiter").state, "no_data");
});

test("existing governance report includes the nine-role snapshot without inventing missing outcomes", () => {
  const report = makeReport({ now: Date.parse("2026-11-27T04:00:00Z") });
  for (const role of ["Босс (ARBITER)", "Проверяющий (INSPECTOR)", "Юрист (LEGAL)", "Разработчик (Qwen)", "Испытатель (QA)", "Связной (INTEGRATOR)", "Советник штаба (RECRUITER)", "Надзиратель (MODERATOR)", "Советник по развитию"]) {
    assert.ok(report.includes(role), "missing " + role);
  }
  assert.match(report, /нет подтверждённых данных/);
  assert.match(report, /выполнять merge или публиковать сайт/);
});

test("Advisor role reports existing rule-based proposals as disconnected, not as live work", () => {
  const report = makeReport({
    staffSignals: {
      development_advisor: {
        state: "no_data", evidence_count: 0,
        detail: "В исходниках есть школьные правила предложений по агрегатам; штаб не получает их результаты, поэтому работа Советника не подтверждена.",
      },
    },
  });
  const existingRules = readFileSync(new URL("../../supabase/migrations/20261109152842_school_scoped_agent_reports_and_free_analysts.sql", import.meta.url), "utf8");
  assert.match(existingRules, /fam_growth_analyst/);
  assert.match(report, /штаб не получает их результаты/);
  assert.match(report, /Советник по развитию\*\* — нет подтверждённых данных/);
});
