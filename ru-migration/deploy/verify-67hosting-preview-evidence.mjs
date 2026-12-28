import { sha256Evidence, statementDigest, verifyCutoverAttestation } from '../compat/cutover-attestation.mjs';

const fail = code => ({ ok: false, code, deployment_authorized: false });
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

// Offline evidence review only. The caller supplies independently trusted keys
// and artifacts. No hosting API, credentials, uploads or billing operations.
export function verify67hostingPreviewEvidence({ archive, accountEvidence, terms, verification, now = Date.now() } = {}) {
  if (!Buffer.isBuffer(archive) || !archive.length || archive.length > 64 * 1024 * 1024
      || !Buffer.isBuffer(accountEvidence) || !accountEvidence.length || accountEvidence.length > 16384
      || !Buffer.isBuffer(terms) || !terms.length || terms.length > 2 * 1024 * 1024
      || !Number.isSafeInteger(now)) return fail('INVALID_PREVIEW_EVIDENCE');
  let evidence;
  try { evidence = JSON.parse(accountEvidence.toString('utf8')); } catch { return fail('INVALID_PREVIEW_EVIDENCE'); }
  const keys = ['account_ref_sha256','observed_at','terms_sha256','region','tariff','always_on',
    'other_paid_services','payment_method_bound','free_limit_action','tls_proxy_host_preserved'];
  if (!exact(evidence, keys) || !hex(evidence.account_ref_sha256) || !hex(evidence.terms_sha256)
      || !iso(evidence.observed_at) || evidence.region !== 'RU' || evidence.tariff !== 'Free'
      || evidence.always_on !== false || evidence.other_paid_services !== false
      || evidence.payment_method_bound !== false || evidence.free_limit_action !== 'suspend'
      || evidence.tls_proxy_host_preserved !== true) return fail('ACCOUNT_CONFIGURATION_REVIEW_REQUIRED');
  const age = now - Date.parse(evidence.observed_at);
  if (age < 0 || age > 86400000) return fail('ACCOUNT_EVIDENCE_EXPIRED');
  if (sha256Evidence(terms) !== evidence.terms_sha256) return fail('TERMS_EVIDENCE_MISMATCH');
  const release = sha256Evidence(archive), artifact = sha256Evidence(accountEvidence);
  const statement = statementDigest({ provider: '67hosting', scope: 'synthetic-preview-only',
    release_sha256: release, account_evidence_sha256: artifact, budget_rub: 0 });
  const common = { purpose: '67hosting-synthetic-preview', release_sha256: release,
    statement_sha256: statement, artifact_sha256: artifact, observed_at: evidence.observed_at };
  const reviewer = verifyCutoverAttestation({ ...common, role: 'infrastructure_reviewer' }, verification, now);
  const owner = verifyCutoverAttestation({ ...common, role: 'release_owner' }, verification, now);
  if (!reviewer.ok || !owner.ok || reviewer.principal_id === owner.principal_id)
    return fail('INDEPENDENT_APPROVAL_REQUIRED');
  return { ok: true, code: 'PREVIEW_EVIDENCE_REVIEWED', release_sha256: release,
    deployment_authorized: false, account_cost_guaranteed: false };
}
