import { createHash } from 'node:crypto';
import { runRuSandboxQa } from './ru-agent-sandbox-qa.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const fail = code => ({ ok: false, code, release_authorized: false });

// Invoke from an independently controlled QA process after loading the saved
// proposal. The developer runner never calls this function or advances QA.
export async function reviewRuAgentTask({ taskId, claimToken, expectedPatchSha256, bridge, ...sandbox } = {}) {
  if (!uuid(taskId) || !uuid(claimToken) || typeof bridge !== 'function'
      || typeof sandbox.patch !== 'string' || typeof expectedPatchSha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(expectedPatchSha256)
      || createHash('sha256').update(sandbox.patch).digest('hex') !== expectedPatchSha256)
    return fail('INVALID_QA_SUBJECT');
  try {
    const result = runRuSandboxQa(sandbox);
    // Configuration, source and engine failures do not establish a test verdict.
    if (!result.ok && result.code !== 'SANDBOX_REGRESSION_FAILED') return result;
    const response = await bridge({ action: 'advance', task_id: taskId, claim_token: claimToken,
      stage: result.ok ? 'qa_passed' : 'qa_failed', patch_sha256: expectedPatchSha256 });
    if (response?.ok !== true || response.advanced !== true) return fail('QA_STATUS_NOT_CONFIRMED');
    return result;
  } catch {
    return fail('QA_STATUS_NOT_CONFIRMED');
  }
}
