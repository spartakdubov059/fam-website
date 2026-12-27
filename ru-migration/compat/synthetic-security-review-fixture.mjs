// Test-only signer. Never use these generated keys as production trust.
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {attestationBytes,statementDigest,sha256Evidence} from './cutover-attestation.mjs';
export function makeSyntheticSecurityReview(digest){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const release_sha256='a'.repeat(64),reviewed_at=new Date().toISOString();
  const review={decision:'approved',digest,release_sha256,reviewed_at};
  const artifact=Buffer.from('synthetic schema review evidence');
  const attestation={purpose:'source_schema_security',role:'security_reviewer',release_sha256,
    statement_sha256:statementDigest(review),artifact_sha256:sha256Evidence(artifact),
    issued_at:reviewed_at,signer_id:'synthetic-reviewer',nonce:randomBytes(16).toString('hex')};
  attestation.signature=sign(null,attestationBytes(attestation),privateKey).toString('base64url');
  const verification={release_sha256,trustedSigners:new Map([['synthetic-reviewer',{
    principal_id:'synthetic-person',roles:['security_reviewer'],publicKey}]]),
    artifacts:new Map([[attestation.artifact_sha256,artifact]]),attestations:[attestation]};
  return {review,verification};
}

// Test-only signer for independent operational disposition receipts.
export function makeSyntheticRestartVerification(decisions,principal_id){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const release_sha256='a'.repeat(64),artifact=Buffer.from('synthetic disposition evidence');
  const artifact_sha256=sha256Evidence(artifact),issued_at=new Date().toISOString();
  const attestations=decisions.map(decision=>{
    const a={purpose:'restart:'+decision.table,role:'migration_reviewer',release_sha256,
      statement_sha256:statementDigest(decision),artifact_sha256,issued_at,
      signer_id:'synthetic-migration-reviewer',nonce:randomBytes(16).toString('hex')};
    return {...a,signature:sign(null,attestationBytes(a),privateKey).toString('base64url')};
  });
  return {release_sha256,trustedSigners:new Map([['synthetic-migration-reviewer',{
    principal_id,roles:['migration_reviewer'],publicKey}]]),
    artifacts:new Map([[artifact_sha256,artifact]]),attestations};
}
