import test from "node:test";
import assert from "node:assert/strict";
import { describeInspectorPipelineResult } from "../../scripts/fam-agent-governance.mjs";

test("uncertain queue response appears in the Boss report and creates one bounded warning", () => {
  const result = describeInspectorPipelineResult({ status: "queue_response_unverified", reason: "enqueue_unconfirmed" });
  assert.match(result.text, /ответ очереди не подтверждён/);
  assert.match(result.text, /повторная постановка и запуск Qwen не выполнялись/);
  assert.deepEqual(result.warnings, [{
    code: "inspector_handoff_unconfirmed",
    severity: "medium",
    count: 1,
    message: "Результат постановки INSPECTOR в очередь не подтверждён; автоматический повтор не выполнялся",
  }]);
});

test("confirmed no-op and denied handoff do not create an unconfirmed warning", () => {
  for (const status of ["queue_not_created", "dispatch_denied", "dispatched", "inspector_denied"]) {
    assert.deepEqual(describeInspectorPipelineResult({ status }).warnings, [], status);
  }
});

test("uncertain GitHub dispatch remains visible without claiming Qwen started", () => {
  const result = describeInspectorPipelineResult({ status: "dispatch_unconfirmed" });
  assert.match(result.text, /принятие запуска GitHub не подтверждено/);
  assert.equal(result.warnings[0]?.code, "inspector_handoff_unconfirmed");
});
