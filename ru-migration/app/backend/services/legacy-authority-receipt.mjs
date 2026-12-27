import { createPublicKey, verify } from 'node:crypto';

// Keys and scopes come from trusted server configuration, never from a request
// or the imported source. No signer or HTTP route is provided here.
export function createLegacyAuthorityReceiptVerifier({ reviewers, now = Date.now } = {}) {
  const keys = new Map();
  if (!Array.isArray(reviewers) || !reviewers.length || typeof now !== 'function')
    throw new TypeError('reviewer configuration required');
  for (const reviewer of reviewers) {
    if (!reviewer || typeof reviewer.id !== 'string' || keys.has(reviewer.id)
        || !Array.isArray(reviewer.schools) || !reviewer.schools.length
        || !Array.isArray(reviewer.roles) || !reviewer.roles.length) throw new TypeError('invalid reviewer configuration');
    const key = createPublicKey(reviewer.publicKey);
    if (key.asymmetricKeyType !== 'ed25519') throw new TypeError('Ed25519 reviewer key required');
    keys.set(reviewer.id, { key, schools: new Set(reviewer.schools), roles: new Set(reviewer.roles) });
  }
  return function verifyReceipt(receipt, expected) {
    try {
      if (!receipt || typeof receipt.payload !== 'string' || receipt.payload.length > 2048
          || typeof receipt.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(receipt.signature)) return false;
      const p = JSON.parse(receipt.payload);
      // v1: version, reviewer, legacy ID, profile digest, school, role, person
      // type, issuer, subject, issued seconds, expiry seconds, unique receipt ID.
      if (!Array.isArray(p) || p.length !== 12 || JSON.stringify(p) !== receipt.payload) return false;
      const [version, reviewerId, legacyUserId, profileVersion, schoolId, role, personType,
        issuer, subject, issuedAt, expiresAt, receiptId] = p;
      const reviewer = keys.get(reviewerId), seconds = Math.floor(now() / 1000);
      if (version !== 'v1' || !reviewer || reviewerId === legacyUserId
          || !reviewer.schools.has(schoolId) || !reviewer.roles.has(role)
          || !['council_member','school_admin','student'].includes(role)
          || !(personType === 'student' && ['council_member','school_admin','student'].includes(role)
            || personType === 'school_staff' && ['student','school_admin'].includes(role))
          || issuer !== 'https://login.yandex.ru' || typeof subject !== 'string' || !/^\d{1,40}$/.test(subject)
          || typeof receiptId !== 'string' || !/^[a-f0-9]{64}$/.test(receiptId)
          || !Number.isSafeInteger(seconds) || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)
          || issuedAt < 0 || issuedAt > seconds || expiresAt <= seconds || expiresAt - issuedAt > 3600
          || !expected || p[2] !== expected.legacyUserId || p[3] !== expected.profileVersion
          || schoolId !== expected.schoolId || role !== expected.role || personType !== expected.personType
          || issuer !== expected.issuer || subject !== expected.subject) return false;
      const signature = Buffer.from(receipt.signature, 'base64url');
      return signature.toString('base64url') === receipt.signature
        && verify(null, Buffer.from(receipt.payload), reviewer.key, signature);
    } catch { return false; }
  };
}
