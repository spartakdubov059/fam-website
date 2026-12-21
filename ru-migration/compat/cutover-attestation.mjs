import { createHash, createPublicKey, verify } from 'node:crypto';

const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{3,100}$/.test(value);
const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const sha256Evidence = value => createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export const statementDigest = value => sha256Evidence(JSON.stringify(canonical(value)));

// The signed bytes are domain-separated and independent of object key order.
export function attestationBytes(a) {
  return Buffer.from(JSON.stringify(['fam-ru-cutover-attestation-v1', a.purpose, a.role,
    a.release_sha256, a.statement_sha256, a.artifact_sha256, a.issued_at, a.signer_id, a.nonce]));
}

// trustedSigners and artifacts must be supplied by the operator's trusted
// process, separately from the untrusted manifest. No keys are discovered.
export function verifyCutoverAttestation(expected, verification, now = Date.now()) {
  const reject = () => ({ ok:false });
  if (!expected || !id(expected.role) || typeof expected.purpose !== 'string'
      || !hex(expected.release_sha256) || !hex(expected.statement_sha256)
      || (expected.artifact_sha256 !== undefined && !hex(expected.artifact_sha256))
      || !Number.isSafeInteger(now) || !(verification?.trustedSigners instanceof Map)
      || !(verification.artifacts instanceof Map) || !Array.isArray(verification.attestations)
      || verification.attestations.length > 100) return reject();
  const matches = verification.attestations.filter(a => a?.purpose === expected.purpose && a?.role === expected.role);
  if (matches.length !== 1) return reject();
  const a = matches[0];
  if (!exact(a, ['purpose','role','release_sha256','statement_sha256','artifact_sha256','issued_at','signer_id','nonce','signature'])
      || a.release_sha256 !== expected.release_sha256 || a.statement_sha256 !== expected.statement_sha256
      || !hex(a.artifact_sha256) || (expected.artifact_sha256 !== undefined && a.artifact_sha256 !== expected.artifact_sha256)
      || !iso(a.issued_at) || !id(a.signer_id) || typeof a.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(a.nonce)
      || typeof a.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(a.signature)) return reject();
  const age = now - Date.parse(a.issued_at);
  if (age < 0 || age > 14 * 86400000 || (expected.observed_at && (!iso(expected.observed_at)
      || Date.parse(a.issued_at) < Date.parse(expected.observed_at)))) return reject();
  const signer = verification.trustedSigners.get(a.signer_id);
  const artifact = verification.artifacts.get(a.artifact_sha256);
  if (!signer || !id(signer.principal_id) || !Array.isArray(signer.roles) || !signer.roles.includes(a.role)
      || !Buffer.isBuffer(artifact) || artifact.length < 1 || artifact.length > 32 * 1024 * 1024
      || sha256Evidence(artifact) !== a.artifact_sha256) return reject();
  try {
    const key = signer.publicKey?.type === 'public' ? signer.publicKey : createPublicKey(signer.publicKey);
    const signature = Buffer.from(a.signature, 'base64url');
    if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64
        || signature.toString('base64url') !== a.signature || !verify(null, attestationBytes(a), key, signature)) return reject();
    return { ok:true, principal_id:signer.principal_id, artifact_sha256:a.artifact_sha256 };
  } catch { return reject(); }
}
