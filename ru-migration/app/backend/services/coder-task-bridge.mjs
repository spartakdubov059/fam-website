import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { buildLegalConsultation } from './fam-legal-consultation.mjs';

const WORKER_ID = 'fam-agent-qwen-coder-v1';
const QA_ID = 'fam-ru-independent-qa-v1';
const MAX_BODY_BYTES = 2048;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODER_TASK_KEYS = new Set(['audit_frontend_runtime', 'audit_client_resilience', 'audit_accessibility', 'audit_agent_infrastructure']);
const CODER_EVENT_CODES = new Set(['js_runtime', 'unhandled_rejection', 'listings_load_failed',
  'notifications_load_failed', 'database_request_failed', 'auth_backend_failed',
  'ci_workflow_failure', 'worker_queue_failure', 'worker_expired_lease',
  'qwen_repeated_failure', 'qwen_stuck_run', 'synthetic_ci_workflow_failure']);
const INSPECTOR_SIGNALS = new Set(['ci_workflow_failure','worker_queue_failure','worker_expired_lease','qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure']);
const INSPECTOR_SKIP_REASONS = new Set(['duplicate_event','signal_cooldown','coder_task_already_active']);
const PAGE_AREAS = new Set(['auth', 'listings', 'notifications', 'database', 'other', 'agent_infrastructure']);
const AGENT_KEYS = new Set(['orchestrator', 'technical', 'database', 'moderation', 'safety', 'quality', 'growth']);
const TASK_STATUSES = new Set(['queued', 'claimed', 'in_progress', 'awaiting_approval', 'blocked', 'completed', 'failed', 'cancelled']);
const MAX_METRIC_ROWS = AGENT_KEYS.size * TASK_STATUSES.size;
const MAX_METRIC_COUNT = 10_000_000;
const BRIDGE_ACTIONS = new Set(['health', 'metrics', 'claim', 'inspector_enqueue', 'start', 'heartbeat', 'advance', 'finish']);

function matchesSecret(provided, expected) {
  if (typeof provided !== 'string' || !provided || typeof expected !== 'string' || Buffer.byteLength(expected) < 32) return false;
  return timingSafeEqual(createHash('sha256').update(provided).digest(), createHash('sha256').update(expected).digest());
}

async function readBody(req) {
  const declared = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { error: 'request_too_large', status: 413 };
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { error: 'request_too_large', status: 413 };
    chunks.push(chunk);
  }
  try { return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { error: 'invalid_json', status: 400 }; }
}

export function createCoderTaskBridge({ queue, token, qaToken, legalDecisionArchive } = {}) {
  if (typeof queue?.claimSafeCoderTask !== 'function' || typeof queue?.finishSafeCoderTask !== 'function'
      || typeof queue?.releaseSafeCoderTask !== 'function'
      || typeof queue?.getAgentTaskQueueHealth !== 'function'
      || typeof queue?.startSafeCoderTask !== 'function'
      || typeof queue?.heartbeatSafeCoderTask !== 'function'
      || typeof queue?.advanceSafeCoderTask !== 'function') {
    throw new TypeError('coder task queue is required');
  }
  return async function handleCoderTaskBridge(req) {
    const diagnosticId = randomUUID();
    let stage = 'request_validation';
    const json = (status, body) => ({ status,
      body: { ...body, diagnostic_id: diagnosticId },
      headers: { 'x-fam-diagnostic-id': diagnosticId },
    });
    if (req.method !== 'POST') return json(405, { ok: false, error: 'method_not_allowed' });
    if (req.headers.origin) return json(403, { ok: false, error: 'origin_not_allowed' });
    if (typeof token !== 'string' || Buffer.byteLength(token) < 32) return json(503, { ok: false, error: 'bridge_not_configured' });
    const provided = req.headers['x-fam-agent-token'];
    const coder = matchesSecret(provided, token);
    // A shared credential cannot establish independent review authority.
    const qaConfigured = typeof qaToken === 'string' && Buffer.byteLength(qaToken) >= 32
      && !matchesSecret(qaToken, token);
    const reviewer = qaConfigured && matchesSecret(provided, qaToken);
    if (!coder && !reviewer) return json(401, { ok: false, error: 'unauthorized' });
    stage = 'request_body';
    let parsed;
    try { parsed = await readBody(req); }
    catch {
      console.error('fam_ru_agent_bridge_failed', JSON.stringify({ diagnostic_id: diagnosticId,
        stage, error_code: 'request_body_read_failed' }));
      return json(400, { ok: false, error: 'invalid_json', error_code: 'request_body_read_failed', stage });
    }
    if (parsed.error) return json(parsed.status, { ok: false, error: parsed.error });
    const body = parsed.value;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { ok: false, error: 'invalid_body' });
    const reviewStage = body.action === 'advance' && ['qa_passed', 'qa_failed'].includes(body.stage);
    if ((reviewStage && (!reviewer || coder)) || (reviewer && !coder && !reviewStage))
      return json(403, { ok: false, error: 'independent_review_required' });
    try {
      stage = 'action_validation';
      if (body.action === 'health' && Object.keys(body).length === 1) {
        stage = 'queue_health';
        const queueHealth = await queue.getAgentTaskQueueHealth();
        const fields = ['queued', 'claimed', 'in_progress', 'awaiting_approval', 'failed_last_24h', 'expired_leases', 'oldest_queued_minutes'];
        if (!queueHealth || typeof queueHealth !== 'object' || Array.isArray(queueHealth)
            || fields.some(field => !Number.isSafeInteger(queueHealth[field]) || queueHealth[field] < 0 || queueHealth[field] > 10_000_000)) {
          return json(502, { ok: false, error: 'invalid_queue_health' });
        }
        return json(200, { ok: true, queue: Object.fromEntries(fields.map(field => [field, queueHealth[field]])) });
      }
      if (body.action === 'metrics' && Object.keys(body).length === 1) {
        if (typeof queue.getAgentTaskMetrics !== 'function') return json(503, { ok: false, error: 'metrics_unavailable' });
        stage = 'queue_metrics';
        const metrics = await queue.getAgentTaskMetrics();
        if (!Array.isArray(metrics) || metrics.length > MAX_METRIC_ROWS || metrics.some(row =>
          !row || typeof row !== 'object' || Array.isArray(row)
          || Object.keys(row).sort().join(',') !== 'agent_key,count,status'
          || !AGENT_KEYS.has(row.agent_key) || !TASK_STATUSES.has(row.status)
          || !Number.isSafeInteger(row.count) || row.count < 0 || row.count > MAX_METRIC_COUNT
        )) return json(502, { ok: false, error: 'invalid_task_metrics' });
        return json(200, { ok: true, metrics: metrics.map(({ agent_key, status, count }) => ({ agent_key, status, count })) });
      }
      if (body.action === 'claim' && Object.keys(body).length === 3
          && typeof body.target_branch === 'string' && typeof body.target_revision === 'string') {
        // Validate the caller's exact target before consuming a queued task.
        // The task-specific advisory is attached below before it is returned.
        try {
          buildLegalConsultation({ scope: 'FAM_RU', branch: body.target_branch,
            revision: body.target_revision, changedFiles: [] });
        } catch {
          return json(400, { ok: false, error: 'legal_preflight_context_invalid' });
        }
        stage = 'claim';
        const task = await queue.claimSafeCoderTask({ workerId: WORKER_ID, leaseSeconds: 7200 });
        if (!task) return json(200, { ok: true, task: null });
        if (!UUID.test(task.id || '') || !UUID.test(task.claim_token || '')
            || !CODER_TASK_KEYS.has(task.task_key)
            || !CODER_EVENT_CODES.has(task.event_code)
            || !PAGE_AREAS.has(task.page_area)
            || !Number.isInteger(task.occurrences) || task.occurrences < 0 || task.occurrences > 1000) {
          if (UUID.test(task.id || '') && UUID.test(task.claim_token || '')) {
            // A malformed task must not be requeued indefinitely and starve
            // valid work. Block only the lease owned by this worker.
            try { await queue.finishSafeCoderTask({ id: task.id, workerId: WORKER_ID,
              claimToken: task.claim_token, resultCode: 'model_blocked' }); } catch {}
          }
          return json(502, { ok: false, error: 'invalid_task_shape' });
        }
        let legalConsultation;
        try {
          legalConsultation = buildLegalConsultation({ scope: 'FAM_RU', branch: body.target_branch,
            revision: body.target_revision, changedFiles: [], taskKey: task.task_key,
            taskEventCode: task.event_code });
        } catch {
          try { await queue.releaseSafeCoderTask({ id: task.id, workerId: WORKER_ID, claimToken: task.claim_token }); } catch {}
          console.error('fam_ru_agent_bridge_failed', JSON.stringify({ diagnostic_id: diagnosticId,
            stage: 'legal_preflight', error_code: 'legal_preflight_unavailable' }));
          return json(503, { ok: false, error: 'legal_preflight_unavailable' });
        }
        stage = 'legal_archive';
        if (typeof legalDecisionArchive?.append !== 'function') {
          try { await queue.releaseSafeCoderTask({ id: task.id, workerId: WORKER_ID, claimToken: task.claim_token }); } catch {}
          return json(503, { ok: false, error: 'legal_archive_unavailable' });
        }
        let archiveReceipt;
        try { archiveReceipt = await legalDecisionArchive.append(legalConsultation); }
        catch { archiveReceipt = null; }
        if (!archiveReceipt?.ok || !/^[0-9a-f]{64}$/.test(archiveReceipt.entry_digest || '')) {
          try { await queue.releaseSafeCoderTask({ id: task.id, workerId: WORKER_ID, claimToken: task.claim_token }); } catch {}
          console.error('fam_ru_agent_bridge_failed', JSON.stringify({ diagnostic_id: diagnosticId,
            stage, error_code: 'legal_archive_write_failed' }));
          return json(503, { ok: false, error: 'legal_archive_write_failed' });
        }
        return json(200, { ok: true, task: { id: task.id, task_key: task.task_key,
          event_code: task.event_code, page_area: task.page_area, occurrences: task.occurrences,
          claim_token: task.claim_token, legal_consultation: legalConsultation,
          legal_archive_entry_digest: archiveReceipt.entry_digest } });
      }
      if (body.action === 'inspector_enqueue' && Object.keys(body).length === 4
          && INSPECTOR_SIGNALS.has(body.signal_code)
          && typeof body.event_id === 'string'
          && /^[a-z0-9:_-]{3,100}$/.test(body.event_id)
          && Number.isSafeInteger(body.occurrences)
          && body.occurrences >= 1
          && body.occurrences <= 1000) {
        stage = 'inspector_enqueue';
        if (typeof queue.enqueueInspectorSignal !== 'function') {
          return json(503, { ok: false, error: 'inspector_unavailable' });
        }
        const result = await queue.enqueueInspectorSignal({
          signalCode: body.signal_code,
          eventId: body.event_id,
          occurrences: body.occurrences,
        });
        if (!result || result.ok !== true || typeof result.task_created !== 'boolean'
            || (result.task_created ? result.reason !== 'queued' || !UUID.test(result.task_id || '')
              : !INSPECTOR_SKIP_REASONS.has(result.reason) || Object.hasOwn(result,'task_id'))) {
          return json(502, { ok: false, error: 'invalid_inspector_result' });
        }
        return json(200, {
          ok: true,
          task_created: result.task_created === true,
          reason: result.reason,
          ...(result.task_created ? { task_id: result.task_id } : {}),
        });
      }
      if (['start', 'heartbeat'].includes(body.action) && Object.keys(body).length === 3
          && UUID.test(body.task_id || '') && UUID.test(body.claim_token || '')) {
        const input = { id: body.task_id, claimToken: body.claim_token, workerId: WORKER_ID };
        stage = body.action === 'start' ? 'start' : 'heartbeat';
        const accepted = body.action === 'start'
          ? await queue.startSafeCoderTask(input)
          : await queue.heartbeatSafeCoderTask(input);
        return json(200, body.action === 'start' ? { ok: true, started: accepted === true }
          : { ok: true, renewed: accepted === true });
      }
      if (body.action === 'advance' && [4, 5, 7].includes(Object.keys(body).length)
          && UUID.test(body.task_id || '') && UUID.test(body.claim_token || '')
          && ['model_generated', 'qa_passed', 'pr_created', 'qa_failed', 'model_no_patch', 'model_failed', 'model_blocked'].includes(body.stage)
          && ((body.stage === 'pr_created' && Object.keys(body).length === 7
              && Number.isSafeInteger(body.pr_number) && body.pr_number > 0 && body.pr_number < 100_000_000
              && body.pr_url === `https://github.com/spartakdubov059/fam-website/pull/${body.pr_number}`
              && typeof body.commit_sha === 'string' && /^[0-9a-f]{40}$/i.test(body.commit_sha))
            || (['model_generated', 'qa_passed', 'qa_failed'].includes(body.stage)
              && Object.keys(body).length === 5 && typeof body.patch_sha256 === 'string' && /^[a-f0-9]{64}$/.test(body.patch_sha256))
            || (['model_no_patch', 'model_failed', 'model_blocked'].includes(body.stage) && Object.keys(body).length === 4))) {
        stage = 'advance';
        const advanced = await queue.advanceSafeCoderTask({ id: body.task_id, claimToken: body.claim_token,
          workerId: WORKER_ID, ...(reviewStage ? { reviewerId: QA_ID } : {}), stage: body.stage, patchSha256: body.patch_sha256, prNumber: body.pr_number, prUrl: body.pr_url, commitSha: body.commit_sha });
        return json(200, { ok: true, advanced: advanced === true });
      }
      if (body.action === 'finish' && Object.keys(body).length === 4 && UUID.test(body.task_id || '')
          && UUID.test(body.claim_token || '')
          && ['model_no_patch', 'model_failed', 'model_blocked'].includes(body.result_code)) {
        stage = 'finish';
        const saved = await queue.finishSafeCoderTask({ id: body.task_id, workerId: WORKER_ID,
          claimToken: body.claim_token, resultCode: body.result_code });
        return json(200, { ok: true, saved: saved === true });
      }
      const action = typeof body.action === 'string' && BRIDGE_ACTIONS.has(body.action) ? body.action : 'unknown';
      console.warn('fam_ru_agent_bridge_rejected', JSON.stringify({ diagnostic_id: diagnosticId,
        stage, error_code: 'invalid_action', action, field_count: Object.keys(body).length }));
      return json(400, { ok: false, error: 'invalid_action' });
    } catch {
      console.error('fam_ru_agent_bridge_failed', JSON.stringify({ diagnostic_id: diagnosticId,
        stage, error_code: 'bridge_execution_failed' }));
      return json(500, { ok: false, error: 'bridge_execution_failed', error_code: 'bridge_execution_failed', stage });
    }
  };
}
