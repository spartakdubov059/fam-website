import {createHash,timingSafeEqual} from 'node:crypto';
import {backupSyntheticCatalogMigration,restoreSyntheticCatalogBackup} from './synthetic-catalog-rehearsal.mjs';
import {decodeSyntheticLinkedBackup,SYNTHETIC_CATALOG_STEP_COUNT} from './synthetic-linked-rehearsal.mjs';
import {backupSyntheticLinkedMedia,decodeSyntheticLinkedMedia,restoreSyntheticLinkedMedia} from './synthetic-linked-media-backup.mjs';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';
import {readSyntheticCatalogIdentityEvidence,validateSyntheticLinkedIdentityEvidence,compareSyntheticLinkedIdentities,checkSyntheticCatalogAccountCoverage} from './synthetic-linked-identity-backup.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const mediaInput=(records,plans)=>({recordBytes:records.bytes,recordSha256:records.sha256,
  profileExport:plans[19],avatarQueue:plans[21]?.exported?.mapping});

// The key and returned ciphertext digest must be retained separately. This
// bundles records, object bytes and identity evidence. Restoring evidence never grants access.
export async function sealSyntheticCatalogBundle({sql,runId,plans,mediaStore,key}={}){
  if(!Buffer.isBuffer(key)||key.length!==32||!Array.isArray(plans)||plans.length!==SYNTHETIC_CATALOG_STEP_COUNT
    ||typeof mediaStore?.get!=='function')return fail('INVALID_CATALOG_BUNDLE_INPUT');
  const records=await backupSyntheticCatalogMigration({sql,runId,plans,mediaStore});
  if(!records.ok)return records;
  const media=await backupSyntheticLinkedMedia(mediaInput(records,plans),{readObject:key=>mediaStore.get(key)});
  if(!media.ok)return media;
  const identities=await readSyntheticCatalogIdentityEvidence(sql,plans[19]);
  if(!identities.ok)return identities;
  const coverage=checkSyntheticCatalogAccountCoverage(plans[19],identities.identities);
  if(!coverage.ok||coverage.missing_user_ids.length)return fail('CATALOG_BACKUP_ACCOUNT_COVERAGE_REQUIRED');
  const payload=Buffer.from(JSON.stringify({version:2,records:records.bytes.toString('base64'),
    records_sha256:records.sha256,media:media.bytes.toString('base64'),media_sha256:media.sha256,
    identities:identities.identities}));
  const sealed=sealSyntheticBackup(payload,key,'bundle');
  return sealed.ok?{...sealed,sha256:hash(sealed.bytes)}:sealed;
}

export function decodeSyntheticCatalogBundle({bytes,sha256,key}={}){
  if(!Buffer.isBuffer(bytes)||bytes.length>28*1024*1024+64||!hex(sha256))return fail('INVALID_CATALOG_BUNDLE_INPUT');
  if(!timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(sha256,'hex')))return fail('CATALOG_BUNDLE_DIGEST_MISMATCH');
  const opened=openSyntheticBackup(bytes,key,'bundle');
  if(!opened.ok)return opened;
  try{
    const env=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if(!exact(env,['version','records','records_sha256','media','media_sha256','identities'])||env.version!==2
      ||!hex(env.records_sha256)||!hex(env.media_sha256))return fail('INVALID_CATALOG_BUNDLE_FORMAT');
    const decode=(value,max)=>{
      if(typeof value!=='string'||value.length>4*Math.ceil(max/3))throw Error('invalid size');
      const b=Buffer.from(value,'base64');
      if(!b.length||b.length>max||b.toString('base64')!==value)throw Error('invalid encoding');
      return b;
    };
    const records={bytes:decode(env.records,8*1024*1024),sha256:env.records_sha256};
    const media={bytes:decode(env.media,12*1024*1024),sha256:env.media_sha256};
    const linked=decodeSyntheticLinkedBackup(records.bytes,records.sha256);
    if(!linked.ok||linked.plans.length!==SYNTHETIC_CATALOG_STEP_COUNT)return fail('CATALOG_BUNDLE_RECORDS_INVALID');
    const identities=validateSyntheticLinkedIdentityEvidence(env.identities);
    if(!identities.ok)return fail('CATALOG_BUNDLE_IDENTITIES_INVALID');
    const coverage=checkSyntheticCatalogAccountCoverage(linked.plans[19],identities.identities);
    if(!coverage.ok||coverage.missing_user_ids.length)return fail('CATALOG_BUNDLE_ACCOUNT_COVERAGE_REQUIRED');
    const profiles=new Map(linked.plans[19].stage_snapshots.map(row=>[row.profile.id,row.profile]));
    if(identities.identities.some(row=>profiles.get(row.user_id)?.school_id!==row.school_id))
      return fail('CATALOG_BUNDLE_IDENTITIES_OUT_OF_SCOPE');
    const input=mediaInput(records,linked.plans);
    const decoded=decodeSyntheticLinkedMedia(media.bytes,media.sha256,input);
    if(!decoded.ok)return fail('CATALOG_BUNDLE_MEDIA_INVALID');
    return {ok:true,records,media,mediaInput:input,identities:identities.identities,object_count:decoded.objects.length,live_cutover_authorized:false};
  }catch{return fail('INVALID_CATALOG_BUNDLE_FORMAT');}
}

// Verify the whole bundle before any write. Object writes are conditional and
// resumable. Records are imported only after all objects have been read back.
export async function restoreSyntheticCatalogBundle({bytes,sha256,key,sql,runId,readObject,putIfAbsent,beforeImport,afterImport,linkVerifiedSyntheticIdentities}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof runId!=='string'
    ||!/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId)||typeof readObject!=='function'||typeof putIfAbsent!=='function'
    ||(beforeImport!==undefined&&typeof beforeImport!=='function')
    ||(afterImport!==undefined&&typeof afterImport!=='function')
    ||(linkVerifiedSyntheticIdentities!==undefined&&typeof linkVerifiedSyntheticIdentities!=='function'))
    return fail('INVALID_CATALOG_BUNDLE_RESTORE');
  const decoded=decodeSyntheticCatalogBundle({bytes,sha256,key});
  if(!decoded.ok)return decoded;
  // Reject conflicting existing identities before creating any objects.
  // Missing identities may still be staged and independently linked later.
  const expectedById=new Map(decoded.identities.map(row=>[row.user_id,row]));
  const compatible=actual=>actual.ok&&actual.identities.every(row=>expectedById.has(row.user_id)
    &&compareSyntheticLinkedIdentities([expectedById.get(row.user_id)],[row]).ok);
  if(!compatible(await readSyntheticCatalogIdentityEvidence(sql,decoded.mediaInput.profileExport)))
    return fail('CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
  const media=await restoreSyntheticLinkedMedia(decoded.media.bytes,decoded.media.sha256,decoded.mediaInput,{readObject,putIfAbsent});
  if(!media.ok)return media;
  const identitiesMatch=async()=>{
    const actual=await readSyntheticCatalogIdentityEvidence(sql,decoded.mediaInput.profileExport);
    if(!actual.ok)return false;
    if(compareSyntheticLinkedIdentities(decoded.identities,actual.identities).ok)return true;
    if(!linkVerifiedSyntheticIdentities)return false;
    // Existing identities must already match exactly. Never overwrite a
    // conflicting account, role or disabled state through the recovery hook.
    if(!compatible(actual))return false;
    const existing=new Set(actual.identities.map(row=>row.user_id));
    const missing=decoded.identities.filter(row=>!existing.has(row.user_id));
    // The normal proof flow cannot safely re-enable a disabled account.
    if(!missing.length||missing.some(row=>!row.active))return false;
    // The adapter must independently verify both account proofs and any
    // privileged-role approval. The bundle itself never grants access.
    try{await linkVerifiedSyntheticIdentities(missing.map(row=>({...row})));}catch{return false;}
    const verified=await readSyntheticCatalogIdentityEvidence(sql,decoded.mediaInput.profileExport);
    return verified.ok&&compareSyntheticLinkedIdentities(decoded.identities,verified.identities).ok;
  };
  let identityBlocked=false;
  const requireIdentities=async()=>{
    if(!await identitiesMatch()){
      identityBlocked=true;
      throw Error('synthetic_identity_verification_required');
    }
  };
  const records=await restoreSyntheticCatalogBackup({sql,runId,...decoded.records,
    async beforeImport(step){
      // Also guard resumed runs whose profile checkpoint already exists.
      if(step!=='school_catalog'&&step!=='legacy_profiles')await requireIdentities();
      // A caller can cancel before the next write, after the identity gate.
      if(beforeImport)await beforeImport(step);
    },
    async afterImport(step){
      if(afterImport)await afterImport(step);
      // Staging profiles never authorizes an account. Stop before importing
      // dependent records until the normal proof-bound linking has succeeded.
      // Recheck after each import as well, before its checkpoint is recorded.
      // A changed identity must stop the remaining steps even on a resumed run.
      if(step!=='school_catalog')await requireIdentities();
    },
    mediaStore:{get:readObject}});
  if(identityBlocked||records.ok&&!await identitiesMatch())
    return {...fail('CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION'),objects_created:media.created};
  return records.ok?{...records,objects_verified:media.verified,objects_created:media.created,identity_evidence:decoded.identities}
    :{...records,objects_created:media.created};
}
