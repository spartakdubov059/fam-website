import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';

const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const REQUEST_KEYS = Object.freeze(['scope', 'branch', 'revision', 'changedFiles', 'taskKey']);
const fail = code => Object.freeze({ ok: false, code, live_cutover_authorized: false });

// RU adapter for the shared FAM LEGAL preflight. The receipt is deterministic
// and advisory; it does not claim that legal sources were checked.
export function createRuLegalPreflight(request) {
  if (!exact(request, REQUEST_KEYS)) return fail('INVALID_LEGAL_PREFLIGHT_REQUEST');
  if (request.scope !== 'FAM_RU') return fail('LEGAL_SCOPE_MISMATCH');
  let guidance;
  try { guidance = buildLegalConsultation(request); }
  catch { return fail('LEGAL_PREFLIGHT_UNAVAILABLE'); }
  if (guidance.scope !== 'FAM_RU' || guidance.branch !== request.branch
      || guidance.revision !== request.revision
      || guidance.status !== 'advisory_review_pending'
      || guidance.human_review_required !== true || guidance.legal_opinion !== false
      || guidance.release_authority !== false
      || guidance.source_verification?.status !== 'not_performed') return fail('INVALID_LEGAL_PREFLIGHT');
  return Object.freeze({
    ok: true,
    code: 'FAM_RU_LEGAL_PREFLIGHT_READY',
    request: Object.freeze({ ...request, changedFiles: Object.freeze([...request.changedFiles]) }),
    guidance,
    live_cutover_authorized: false,
  });
}

export function verifyRuLegalPreflight(receipt) {
  if (!exact(receipt, ['ok', 'code', 'request', 'guidance', 'live_cutover_authorized'])
      || receipt.ok !== true || receipt.code !== 'FAM_RU_LEGAL_PREFLIGHT_READY'
      || receipt.live_cutover_authorized !== false) return fail('INVALID_LEGAL_PREFLIGHT');
  const expected = createRuLegalPreflight(receipt.request);
  if (!expected.ok || JSON.stringify(receipt.guidance) !== JSON.stringify(expected.guidance)) {
    return fail('LEGAL_PREFLIGHT_RECEIPT_MISMATCH');
  }
  return Object.freeze({
    ok: true,
    code: 'FAM_RU_LEGAL_PREFLIGHT_VERIFIED',
    guidance: expected.guidance,
    live_cutover_authorized: false,
  });
}
