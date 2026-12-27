import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { attestationBytes, statementDigest } from './cutover-attestation.mjs';
import { evaluateFamCutoverReadiness } from './fam-cutover-readiness.mjs';
import { LEGAL_CUTOVER_CRITERIA, evaluateLegalCutoverEvidence } from './fam-legal-cutover-evidence.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const observed = '2026-11-27T00:00:00.000Z';
const evaluationAt = '2026-11-27T12:00:00.000Z';
const receipt = (kind, name) => {
  const subject_sha256 = sha('approved-cutover-subject');
  const producer = 'independent-test-reporter';
  const evidence_sha256 = sha(JSON.stringify({ kind, subject_sha256, observed_at: observed, producer }));
  return { kind, subject_sha256, evidence_sha256, observed_at: observed, producer };
};
const ready = () => ({
  target_mode: 'real-cutover',
  source_inventory: receipt('inventory', 'source'),
  ru_schema_inventory: receipt('inventory', 'ru'),
  ci_evidence: receipt('ci', 'ci'),
  security_evidence: receipt('security', 'security'),
  mobile_evidence: receipt('mobile', 'mobile'),
  operational_evidence: receipt('operational', 'operational'),
  legacy_identity_evidence: receipt('identity', 'legacy'),
  yandex_identity_evidence: receipt('identity', 'yandex'),
  cloud_evidence: receipt('cloud', 'cloud'),
  legal_evidence: {
    version: 1,
    release_sha256: sha('approved-cutover-subject'),
    receipts: LEGAL_CUTOVER_CRITERIA.map(({id}) => ({
      criterion: id,
      release_sha256: sha('approved-cutover-subject'),
      artifact_sha256: sha('synthetic:' + id),
      reviewed_at: observed,
      status: 'reviewed',
    })),
  },
  owner_authorization: {
    authorization_id: 'owner-cutover-approved-20261127',
    subject_sha256: sha('approved-cutover-subject'),
    observed_at: observed,
    producer: 'owner-offline-attestation',
    scope: 'real-cutover',
  },
});

test('cutover gate always blocks real cutover until external legal and technical verification exists', () => {
  const result = evaluateFamCutoverReadiness(ready(), { evaluation_at: evaluationAt });
  assert.equal(result.ok, false);
  assert.equal(result.live_cutover_authorized, false);
  assert.ok(result.blockers.includes('legal: trusted operator and school verification configuration missing'));
  assert.ok(result.blockers.includes('trusted technical and owner verification configuration missing'));
});

test('cutover gate stays fail-closed for synthetic mode and stale evidence', () => {
  const synthetic = ready();
  synthetic.target_mode = 'synthetic';
  assert.equal(evaluateFamCutoverReadiness(synthetic, { evaluation_at: evaluationAt }).live_cutover_authorized, false);
  const stale = ready();
  stale.ci_evidence.observed_at = '2026-01-01T00:00:00.000Z';
  assert.equal(evaluateFamCutoverReadiness(stale, { evaluation_at: evaluationAt }).live_cutover_authorized, false);
});

test('cutover gate rejects malformed readiness manifests', () => {
  assert.deepEqual(evaluateFamCutoverReadiness({ ci_green: true }).blockers, ['invalid_readiness_manifest']);
  const input = ready();
  input.extra = true;
  assert.deepEqual(evaluateFamCutoverReadiness(input).blockers, ['invalid_readiness_manifest']);
});

for (const [label, mutate] of [
  ['missing localization', x => { x.receipts = x.receipts.filter(r => r.criterion !== 'localization'); }],
  ['wrong release', x => { x.release_sha256 = sha('other'); }],
  ['duplicate', x => { x.receipts[1] = x.receipts[0]; }],
  ['expired', x => { x.receipts[0].reviewed_at = '2026-01-01T00:00:00.000Z'; }],
  ['future', x => { x.receipts[0].reviewed_at = '2026-12-01T00:00:00.000Z'; }],
  ['invalid hash', x => { x.receipts[0].artifact_sha256 = 'not-a-digest'; }],
  ['unreviewed', x => { x.receipts[0].status = 'pending'; }],
  ['extra raw field', x => { x.receipts[0].raw_document = 'synthetic prohibited field'; }],
]) {
  test('legal gate blocks ' + label, () => {
    const input = ready();
    mutate(input.legal_evidence);
    const result = evaluateLegalCutoverEvidence(input.legal_evidence, input.owner_authorization.subject_sha256, Date.parse(evaluationAt));
    assert.equal(result.ok, false);
    assert.equal(result.live_cutover_authorized, false);
  });
}

test('validly digested evidence for another release is rejected', () => {
  const input = ready();
  const r = input.security_evidence;
  r.subject_sha256 = sha('another release');
  r.evidence_sha256 = sha(JSON.stringify({
    kind: r.kind, subject_sha256: r.subject_sha256, observed_at: r.observed_at, producer: r.producer,
  }));
  const result = evaluateFamCutoverReadiness(input, { evaluation_at: evaluationAt });
  assert.ok(result.blockers.includes('release mismatch for security_evidence'));
  assert.equal(result.live_cutover_authorized, false);
});

function signedFixture(currentTime = null) {
  const manifest=ready(), release=manifest.owner_authorization.subject_sha256;
  if(currentTime){
    for(const key of ['source_inventory','ru_schema_inventory','ci_evidence','security_evidence',
      'mobile_evidence','operational_evidence','legacy_identity_evidence','yandex_identity_evidence','cloud_evidence']){
      const r=manifest[key];r.observed_at=currentTime;
      r.evidence_sha256=sha(JSON.stringify({kind:r.kind,subject_sha256:r.subject_sha256,observed_at:r.observed_at,producer:r.producer}));
    }
    manifest.owner_authorization.observed_at=currentTime;
    for(const r of manifest.legal_evidence.receipts)r.reviewed_at=currentTime;
  }
  const verification={trustedSigners:new Map(),artifacts:new Map(),attestations:[]};
  const keys=new Map();
  function add(purpose,role,statement,artifact) {
    if (!keys.has(role)) {
      const pair=generateKeyPairSync('ed25519'), signerId='signer_'+role;
      keys.set(role,{...pair,signerId});
      verification.trustedSigners.set(signerId,{publicKey:pair.publicKey,principal_id:'person_'+role,roles:[role]});
    }
    const {privateKey,signerId}=keys.get(role);
    const bytes=Buffer.from(artifact), artifact_sha256=sha(bytes);
    verification.artifacts.set(artifact_sha256,bytes);
    const attestation={purpose,role,release_sha256:release,statement_sha256:statementDigest(statement),
      artifact_sha256,issued_at:currentTime||'2026-11-27T06:00:00.000Z',signer_id:signerId,nonce:randomBytes(16).toString('hex')};
    attestation.signature=sign(null,attestationBytes(attestation),privateKey).toString('base64url');
    verification.attestations.push(attestation);
  }
  const roles={source_inventory:'technical_reviewer',ru_schema_inventory:'technical_reviewer',
    ci_evidence:'technical_reviewer',security_evidence:'security_reviewer',mobile_evidence:'technical_reviewer',
    operational_evidence:'operations_reviewer',legacy_identity_evidence:'identity_reviewer',
    yandex_identity_evidence:'identity_reviewer',cloud_evidence:'infra_reviewer'};
  for (const [purpose,role] of Object.entries(roles)) add(purpose,role,manifest[purpose],'artifact:'+purpose);
  for (const receipt of manifest.legal_evidence.receipts) {
    const roles=receipt.criterion==='school_and_operator_approval'
      ? ['legal_reviewer','operator_approver','school_approver'] : ['legal_reviewer'];
    for (const role of roles) add('legal:'+receipt.criterion,role,receipt,'synthetic:'+receipt.criterion);
  }
  add('owner_authorization','release_owner',manifest.owner_authorization,'owner approval');
  return {manifest,verification};
}

test('independently signed release evidence can be reviewed without authorizing deployment', () => {
  const {manifest,verification}=signedFixture();
  const result=evaluateFamCutoverReadiness(manifest,{evaluation_at:evaluationAt,verification});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.ready_for_owner_review,true);
  assert.equal(result.live_cutover_authorized,false);
});

test('tampered artifacts, signatures, duplicate approvals and shared principals remain blocked', () => {
  for (const mutate of [
    v=>v.artifacts.set(v.attestations[0].artifact_sha256,Buffer.from('changed')),
    v=>{v.attestations[0].signature='A'.repeat(86);},
    v=>v.attestations.push({...v.attestations[0]}),
    v=>{v.trustedSigners.get('signer_school_approver').principal_id='person_operator_approver';},
    v=>{v.trustedSigners.get('signer_release_owner').principal_id='person_security_reviewer';},
    v=>{v.attestations[0].issued_at='2026-10-01T00:00:00.000Z';},
  ]) {
    const {manifest,verification}=signedFixture(); mutate(verification);
    const result=evaluateFamCutoverReadiness(manifest,{evaluation_at:evaluationAt,verification});
    assert.equal(result.ok,false);
    assert.equal(result.live_cutover_authorized,false);
  }
});

test('security approval cannot be issued by the technical reviewer under another signing key', () => {
  const {manifest,verification}=signedFixture();
  verification.trustedSigners.get('signer_security_reviewer').principal_id='person_technical_reviewer';
  const result=evaluateFamCutoverReadiness(manifest,{evaluation_at:evaluationAt,verification});
  assert.equal(result.ok,false);
  assert.ok(result.blockers.includes('security review must be independent of technical review'));
});

test('offline review loader preserves independent signatures and rejects ambiguous trust',async()=>{
  const {parseTrustedSigners,loadCutoverVerification,reviewCutoverDirectories}=await import('./fam-cutover-readiness-review.mjs');
  const {manifest,verification}=signedFixture();
  const trust={version:1,signers:[...verification.trustedSigners].map(([signer_id,s])=>({
    signer_id,principal_id:s.principal_id,roles:s.roles,
    public_key:s.publicKey.export({type:'spki',format:'pem'})
  }))};
  const loaded=await loadCutoverVerification(trust,verification.attestations,async hash=>verification.artifacts.get(hash));
  assert.equal(evaluateFamCutoverReadiness(manifest,{evaluation_at:evaluationAt,verification:loaded}).ok,true);
  assert.throws(()=>parseTrustedSigners({...trust,signers:[...trust.signers,{...trust.signers[0],signer_id:'other_signer',principal_id:'other_person'}]}));
  assert.throws(()=>parseTrustedSigners({...trust,signers:[{...trust.signers[0],roles:['unknown']}]}));
  await assert.rejects(loadCutoverVerification(trust,[{artifact_sha256:'../escape'}],async()=>Buffer.from('x')));
  await assert.rejects(reviewCutoverDirectories('.', '.'));
});

test('offline command verifies a real directory bundle and rejects changed artifacts',async()=>{
  const {mkdtemp,mkdir,writeFile,realpath}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const execute=promisify(execFile);
  // Only synthetic files are created in the operating system temporary area.
  const root=await mkdtemp(join(await realpath(tmpdir()),'volna-cutover-test-'));
  const trustDir=join(root,'trust'),evidenceDir=join(root,'evidence'),artifactDir=join(evidenceDir,'artifacts');
  await mkdir(trustDir);await mkdir(artifactDir,{recursive:true});
  const {manifest,verification}=signedFixture(new Date().toISOString());
  const signers=[...verification.trustedSigners].map(([signer_id,s])=>({
    signer_id,principal_id:s.principal_id,roles:s.roles,public_key:s.publicKey.export({type:'spki',format:'pem'})
  }));
  await writeFile(join(trustDir,'signers.json'),JSON.stringify({version:1,signers}));
  await writeFile(join(evidenceDir,'manifest.json'),JSON.stringify(manifest));
  await writeFile(join(evidenceDir,'attestations.json'),JSON.stringify(verification.attestations));
  for(const [hash,bytes] of verification.artifacts)await writeFile(join(artifactDir,hash),bytes);
  const script=fileURLToPath(new URL('./fam-cutover-readiness-review.mjs',import.meta.url));
  const args=[script,'--trust-dir',trustDir,'--evidence-dir',evidenceDir];
  const result=JSON.parse((await execute(process.execPath,args)).stdout);
  assert.equal(result.ready_for_owner_review,true);
  assert.equal(result.live_cutover_authorized,false);
  await writeFile(join(artifactDir,verification.attestations[0].artifact_sha256),'changed');
  await assert.rejects(execute(process.execPath,args),error=>error.code===1);
});
