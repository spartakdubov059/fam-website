// Independent result contract for the offline audit runner. A passing static
// test suite never establishes that a deployed site was repaired.
const EXPECTED = Object.freeze({
  audit_accessibility: 6,
  audit_client_resilience: 5,
  audit_frontend_runtime: 8,
});
export function verifyStaffSafeAudit(result, expectedRevision) {
  const fail = () => { throw Error("safe_audit_qa_failed"); };
  if (!result || Object.keys(result).length !== 7 ||
      !Object.keys(EXPECTED).includes(result.task_key) ||
      !/^[0-9a-f]{40}$/.test(expectedRevision || "") ||
      result.revision !== expectedRevision || result.mode !== "offline_static" ||
      !Number.isSafeInteger(result.duration_ms) || result.duration_ms < 0 ||
      !result.counts || Object.keys(result.counts).length !== 5) fail();
  const c = result.counts;
  if (![c.tests,c.passed,c.failed,c.skipped,c.todo].every(n=>Number.isSafeInteger(n) && n>=0) ||
      c.tests < EXPECTED[result.task_key] || c.passed !== c.tests ||
      c.failed !== 0 || c.skipped !== 0 || c.todo !== 0 ||
      result.exit_code !== 0 || result.source_unchanged !== true) fail();
  return Object.freeze({status:"passed", scope:"static_tests_only", release_authorized:false});
}
