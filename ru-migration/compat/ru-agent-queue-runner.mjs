import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';
import { prepareRuAgentProposal } from './ru-agent-proposal.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const fail = code => ({ ok: false, code, release_authorized: false });

// Run one claim at a time. Stop requests allow the current task to finish;
// an idle or unavailable queue is polled with a delay.
export async function watchRuAgentQueue({ runOne, signal, wait = ms => delay(ms, undefined, { signal }), report = () => {} } = {}) {
  if (typeof runOne !== 'function' || !signal || typeof wait !== 'function' || typeof report !== 'function')
    return fail('INVALID_AGENT_WATCH_CONFIGURATION');
  while (!signal.aborted) {
    let result;
    try { result = await runOne(); } catch { result = fail('AGENT_RUNNER_UNAVAILABLE'); }
    report(result?.code || 'AGENT_RUNNER_UNAVAILABLE');
    if (signal.aborted) break;
    const interval = result?.code === 'NO_AGENT_TASK' ? 15000 : result?.ok === true ? 1000 : 60000;
    try { await wait(interval); } catch { if (!signal.aborted) return fail('AGENT_WATCH_WAIT_FAILED'); }
  }
  return { ok: true, code: 'AGENT_WATCH_STOPPED', release_authorized: false };
}

// Transport and private artifact storage are supplied by the isolated operator.
// Only the existing bridge may change queue state. No QA or PR stage is issued.
export async function runRuAgentQueueTask({ cwd, branch, revision, bridge, model, saveProposal, preflight } = {}) {
  if (typeof bridge !== 'function' || typeof model !== 'function' || typeof saveProposal !== 'function')
    return fail('INVALID_RUNNER_CONFIGURATION');
  if (preflight !== undefined && typeof preflight !== 'function') return fail('INVALID_RUNNER_CONFIGURATION');
  if (typeof branch !== 'string' || !/^(?:codex\/|migration\/)/.test(branch)
      || typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision))
    return fail('ISOLATED_REVISION_REQUIRED');
  try {
    const claim = await bridge({ action: 'claim', target_branch: branch, target_revision: revision });
    if (claim?.ok !== true) return fail('AGENT_CLAIM_UNAVAILABLE');
    if (claim.task === null) return { ok: true, code: 'NO_AGENT_TASK', release_authorized: false };
    const task = claim.task;
    if (!uuid(task?.id) || !uuid(task?.claim_token)) return fail('INVALID_AGENT_CLAIM');
    const lease = { task_id: task.id, claim_token: task.claim_token };
    const expected = buildLegalConsultation({ scope: 'FAM_RU', branch, revision,
      taskKey: task.task_key, taskEventCode: task.event_code, changedFiles: [] });
    if (JSON.stringify(task.legal_consultation) !== JSON.stringify(expected)
        || !/^[a-f0-9]{64}$/.test(task.legal_archive_entry_digest || ''))
      return fail('AGENT_LEGAL_RECEIPT_MISMATCH');
    const started = await bridge({ action: 'start', ...lease });
    if (started?.ok !== true || started.started !== true) return fail('AGENT_START_REJECTED');
    const proposal = await prepareRuAgentProposal({ cwd, branch, revision, taskKey: task.task_key,
      taskEventCode: task.event_code, model, preflight });
    if (!proposal.ok) {
      const resultCode = proposal.code === 'NO_PATCH_PROPOSED' ? 'model_no_patch'
        : proposal.code === 'LOCAL_MODEL_UNAVAILABLE' ? 'model_failed' : 'model_blocked';
      const finished = await bridge({ action: 'finish', ...lease, result_code: resultCode });
      return finished?.ok === true && finished.saved === true
        ? fail(proposal.code) : fail('AGENT_FINISH_REJECTED');
    }
    // Saving must succeed before the queue can report a generated proposal.
    const saved = await saveProposal({ taskId: task.id, claimToken: task.claim_token, revision, proposal });
    if (saved !== true) return fail('AGENT_ARTIFACT_NOT_SAVED');
    const advanced = await bridge({ action: 'advance', ...lease, stage: 'model_generated', patch_sha256: proposal.review.patch_sha256 });
    if (advanced?.ok !== true || advanced.advanced !== true) return fail('AGENT_ADVANCE_REJECTED');
    return { ok: true, code: 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA',
      task_id: task.id, patch_sha256: proposal.review.patch_sha256, release_authorized: false };
  } catch {
    // An uncertain transport or storage result must never advance the task.
    return fail('AGENT_RUNNER_UNAVAILABLE');
  }
}
