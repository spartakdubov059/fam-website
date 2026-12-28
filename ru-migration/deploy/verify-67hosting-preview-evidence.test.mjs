import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { attestationBytes, sha256Evidence, statementDigest } from '../compat/cutover-attestation.mjs';
import { verify67hostingPreviewEvidence } from './verify-67hosting-preview-evidence.mjs';

function fixture() {
  const now = Date.now(), archive = Buffer.from('synthetic archive'), terms = Buffer.from('synthetic terms');
  const accountEvidence = Buffer.from(JSON.stringify({ account_ref_sha256: 'a'.repeat(64),
    observed_at: new Date(now - 1000).toISOString(), terms_sha256: sha256Evidence(terms),
    region: 'RU', tariff: 'Free', always_on: false, other_paid_services: false,
    payment_method_bound: false, free_limit_action: 'suspend', tls_proxy_host_preserved: true }));
  const release = sha256Evidence(archive), artifact = sha256Evidence(accountEvidence);
  const statement = statementDigest({ provider: '67hosting', scope: 'synthetic-preview-only',
    release_sha256: release, account_evidence_sha256: artifact, budget_rub: 0 });
  const trustedSigners = new Map(), attestations = [];
  for (const [signer_id, role, principal_id] of [
    ['review-key', 'infrastructure_reviewer', 'review-person'], ['owner-key', 'release_owner', 'owner-person']
  ]) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    trustedSigners.set(signer_id, { publicKey, roles: [role], principal_id });
    const a = { purpose: '67hosting-synthetic-preview', role, release_sha256: release,
      statement_sha256: statement, artifact_sha256: artifact, issued_at: new Date(now).toISOString(),
      signer_id, nonce: randomBytes(16).toString('hex') };
    a.signature = sign(null, attestationBytes(a), privateKey).toString('base64url');
    attestations.push(a);
  }
  return { archive, terms, accountEvidence, now, verification: {
    trustedSigners, artifacts: new Map([[artifact, accountEvidence]]), attestations } };
}

test('requires independently signed evidence for the exact archive and terms', () => {
  const input = fixture();
  const result = verify67hostingPreviewEvidence(input);
  assert.equal(result.ok, true);
  assert.equal(result.deployment_authorized, false);
  assert.equal(result.account_cost_guaranteed, false);
  assert.equal(verify67hostingPreviewEvidence({ ...input, archive: Buffer.from('changed') }).ok, false);
  assert.equal(verify67hostingPreviewEvidence({ ...input, terms: Buffer.from('changed') }).code, 'TERMS_EVIDENCE_MISMATCH');
  assert.equal(verify67hostingPreviewEvidence({ ...input, now: input.now + 86400001 }).code, 'ACCOUNT_EVIDENCE_EXPIRED');
  input.verification.trustedSigners.get('owner-key').principal_id = 'review-person';
  assert.equal(verify67hostingPreviewEvidence(input).code, 'INDEPENDENT_APPROVAL_REQUIRED');
});

test('rejects missing evidence and unsigned or modified account claims', () => {
  const input = fixture();
  input.verification.attestations.pop();
  assert.equal(verify67hostingPreviewEvidence(input).ok, false);
  const evidence = JSON.parse(input.accountEvidence.toString());
  evidence.always_on = true;
  assert.equal(verify67hostingPreviewEvidence({ ...input, accountEvidence: Buffer.from(JSON.stringify(evidence)) }).code,
    'ACCOUNT_CONFIGURATION_REVIEW_REQUIRED');
  assert.equal(verify67hostingPreviewEvidence({ ...input, verification: undefined }).ok, false);
});
