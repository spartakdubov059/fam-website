import {createHash,timingSafeEqual} from 'node:crypto';
import {backupSyntheticCatalogMigration,restoreSyntheticCatalogBackup} from './synthetic-catalog-rehearsal.mjs';
import {decodeSyntheticLinkedBackup,syntheticCatalogPlan,SYNTHETIC_CATALOG_STEP_COUNT,MAX_SYNTHETIC_RECORD_PARTS_BYTES} from './synthetic-linked-rehearsal.mjs';
import {sealSyntheticRecordParts,openSyntheticRecordParts} from './synthetic-record-parts.mjs';
import {backupSyntheticLinkedMedia,decodeSyntheticLinkedMedia,restoreSyntheticLinkedMedia} from './synthetic-linked-media-backup.mjs';
import {sealSyntheticLinkedMediaParts,decodeSyntheticLinkedMediaParts,verifySyntheticLinkedMediaParts,restoreSyntheticLinkedMediaParts} from './synthetic-linked-media-parts.mjs';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';
import {readSyntheticCatalogIdentityEvidence,validateSyntheticLinkedIdentityEvidence,compareSyntheticLinkedIdentities,checkSyntheticCatalogAccountCoverage,checkSyntheticIdentityInventory} from './synthetic-linked-identity-backup.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const mediaInput=(records,plans)=>({recordBytes:records.bytes,recordSha256:records.sha256,recordMaxBytes:records.maxBytes,
  profileExport:syntheticCatalogPlan(plans,'legacy_profiles'),avatarQueue:syntheticCatalogPlan(plans,'avatar_review_queue')?.exported?.mapping});

// The key and returned ciphertext digest must be retained separately. This
// bundles records, object bytes and identity evidence. Restoring evidence never grants access.
export async function sealSyntheticCatalogBundle({sql,runId,plans,mediaStore,key,mediaParts,recordParts}={}){
  if(!Buffer.isBuffer(key)||key.length!==32||!Array.isArray(plans)||plans.length!==SYNTHETIC_CATALOG_STEP_COUNT
    ||typeof mediaStore?.get!=='function')return fail('INVALID_CATALOG_BUNDLE_INPUT');
  if(recordParts&&!mediaParts)return fail('CATALOG_RECORD_PARTS_REQUIRE_MEDIA_PARTS');
  const recordRoot=recordParts?await sealSyntheticRecordParts({sql,runId,plans,mediaStore},
    {key,putPartIfAbsent:recordParts.putPartIfAbsent,readPart:recordParts.readPart}):null;
  if(recordRoot&&!recordRoot.ok)return recordRoot;
  const records=recordRoot?{ok:true,...recordRoot.records,maxBytes:MAX_SYNTHETIC_RECORD_PARTS_BYTES}
    :await backupSyntheticCatalogMigration({sql,runId,plans,mediaStore});
  if(!records.ok)return records;
  const input=mediaInput(records,plans);
  const media=mediaParts
    ? await sealSyntheticLinkedMediaParts(input,{key,readObject:key=>mediaStore.get(key),
      putPartIfAbsent:mediaParts.putPartIfAbsent,readPart:mediaParts.readPart})
    : await backupSyntheticLinkedMedia(input,{readObject:key=>mediaStore.get(key)});
  if(!media.ok)return media;
  const profiles=syntheticCatalogPlan(plans,'legacy_profiles');
  const identities=await readSyntheticCatalogIdentityEvidence(sql,profiles);
  if(!identities.ok)return identities;
  const coverage=checkSyntheticCatalogAccountCoverage(profiles,identities.identities);
  if(!coverage.ok||coverage.missing_user_ids.length||coverage.review_required.length)return fail('CATALOG_BACKUP_ACCOUNT_COVERAGE_REQUIRED');
  const recordPayload=recordRoot??records;
  const payload=Buffer.from(JSON.stringify({version:recordParts?4:mediaParts?3:2,...(mediaParts?{media_format:'parts'}:{}),
    records:recordPayload.bytes.toString('base64'),records_sha256:recordPayload.sha256,
    media:media.bytes.toString('base64'),media_sha256:media.sha256,
    identities:identities.identities}));
  const sealed=sealSyntheticBackup(payload,key,'bundle');
  return sealed.ok?{...sealed,sha256:hash(sealed.bytes)}:sealed;
}

function decodeCatalogBundle({bytes,sha256,key}={},verifiedRecords){
  if(!Buffer.isBuffer(bytes)||bytes.length>28*1024*1024+64||!hex(sha256))return fail('INVALID_CATALOG_BUNDLE_INPUT');
  if(!timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(sha256,'hex')))return fail('CATALOG_BUNDLE_DIGEST_MISMATCH');
  const opened=openSyntheticBackup(bytes,key,'bundle');
  if(!opened.ok)return opened;
  try{
    const env=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    const fields=['version','records','records_sha256','media','media_sha256','identities'];
    if([3,4].includes(env?.version))fields.push('media_format');
    if(!exact(env,fields)||![2,3,4].includes(env.version)||([3,4].includes(env.version)&&env.media_format!=='parts')
      ||!hex(env.records_sha256)||!hex(env.media_sha256))return fail('INVALID_CATALOG_BUNDLE_FORMAT');
    const decode=(value,max)=>{
      if(typeof value!=='string'||value.length>4*Math.ceil(max/3))throw Error('invalid size');
      const b=Buffer.from(value,'base64');
      if(!b.length||b.length>max||b.toString('base64')!==value)throw Error('invalid encoding');
      return b;
    };
    if(env.version===4&&(!verifiedRecords||verifiedRecords.rootSha!==env.records_sha256))
      return fail('CATALOG_RECORD_PARTS_REQUIRED');
    const records=env.version===4?{bytes:verifiedRecords.bytes,sha256:verifiedRecords.sha256,maxBytes:MAX_SYNTHETIC_RECORD_PARTS_BYTES}
      :{bytes:decode(env.records,8*1024*1024),sha256:env.records_sha256};
    const media={bytes:decode(env.media,12*1024*1024),sha256:env.media_sha256};
    const linked=decodeSyntheticLinkedBackup(records.bytes,records.sha256,{maxBytes:records.maxBytes});
    if(!linked.ok||linked.plans.length!==SYNTHETIC_CATALOG_STEP_COUNT)return fail('CATALOG_BUNDLE_RECORDS_INVALID');
    const identities=validateSyntheticLinkedIdentityEvidence(env.identities);
    if(!identities.ok)return fail('CATALOG_BUNDLE_IDENTITIES_INVALID');
    const profilesPlan=syntheticCatalogPlan(linked.plans,'legacy_profiles');
    const coverage=checkSyntheticCatalogAccountCoverage(profilesPlan,identities.identities);
    if(!coverage.ok||coverage.missing_user_ids.length||coverage.review_required.length)return fail('CATALOG_BUNDLE_ACCOUNT_COVERAGE_REQUIRED');
    const profiles=new Map(profilesPlan.stage_snapshots.map(row=>[row.profile.id,row.profile]));
    if(identities.identities.some(row=>profiles.get(row.user_id)?.school_id!==row.school_id))
      return fail('CATALOG_BUNDLE_IDENTITIES_OUT_OF_SCOPE');
    const input=mediaInput(records,linked.plans);
    const mediaFormat=env.version>=3?'parts':'inline';
    const decoded=mediaFormat==='parts'?decodeSyntheticLinkedMediaParts({...media,key,input})
      :decodeSyntheticLinkedMedia(media.bytes,media.sha256,input);
    if(!decoded.ok)return fail('CATALOG_BUNDLE_MEDIA_INVALID');
    return {ok:true,records,media,mediaFormat,mediaInput:input,identities:identities.identities,
      object_count:mediaFormat==='parts'?decoded.refs.length:decoded.objects.length,live_cutover_authorized:false};
  }catch{return fail('INVALID_CATALOG_BUNDLE_FORMAT');}
}

export function decodeSyntheticCatalogBundle(options){return decodeCatalogBundle(options);}

export async function decodeSyntheticCatalogBundleWithParts(options={}){
  const initial=decodeCatalogBundle(options);
  if(initial.code!=='CATALOG_RECORD_PARTS_REQUIRED')return initial;
  const opened=openSyntheticBackup(options.bytes,options.key,'bundle');
  if(!opened.ok)return opened;
  try{
    const env=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    const root=Buffer.from(env.records,'base64');
    if(root.toString('base64')!==env.records)return fail('CATALOG_RECORDS_INVALID');
    const records=await openSyntheticRecordParts({bytes:root,sha256:env.records_sha256,key:options.key,readPart:options.readRecordPart});
    if(!records.ok)return records;
    return decodeCatalogBundle(options,{...records,rootSha:env.records_sha256});
  }catch{return fail('CATALOG_RECORDS_INVALID');}
}

// Verify the whole bundle before any write. Object writes are conditional and
// resumable. Records are imported only after all objects have been read back.
export async function restoreSyntheticCatalogBundle({bytes,sha256,key,sql,runId,readObject,putIfAbsent,readMediaPart,readRecordPart,beforeImport,afterImport,linkVerifiedSyntheticIdentities,requireCompleteIdentityInventory=false}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof runId!=='string'
    ||!/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId)||typeof readObject!=='function'||typeof putIfAbsent!=='function'
    ||(beforeImport!==undefined&&typeof beforeImport!=='function')
    ||(afterImport!==undefined&&typeof afterImport!=='function')
    ||(linkVerifiedSyntheticIdentities!==undefined&&typeof linkVerifiedSyntheticIdentities!=='function')
    ||typeof requireCompleteIdentityInventory!=='boolean')
    return fail('INVALID_CATALOG_BUNDLE_RESTORE');
  const decoded=await decodeSyntheticCatalogBundleWithParts({bytes,sha256,key,readRecordPart});
  if(!decoded.ok)return decoded;
  if(requireCompleteIdentityInventory){
    const inventory=await checkSyntheticIdentityInventory(sql,decoded.identities);
    if(!inventory.ok)return inventory;
  }
  const partOptions={...decoded.media,key,input:decoded.mediaInput,readPart:readMediaPart,readObject,putIfAbsent};
  if(decoded.mediaFormat==='parts'){
    const verified=await verifySyntheticLinkedMediaParts(partOptions);
    if(!verified.ok)return verified;
  }
  // Reject conflicting existing identities before creating any objects.
  // Missing identities may still be staged and independently linked later.
  const expectedById=new Map(decoded.identities.map(row=>[row.user_id,row]));
  const compatible=actual=>actual.ok&&actual.identities.every(row=>expectedById.has(row.user_id)
    &&compareSyntheticLinkedIdentities([expectedById.get(row.user_id)],[row]).ok);
  if(!compatible(await readSyntheticCatalogIdentityEvidence(sql,decoded.mediaInput.profileExport)))
    return fail('CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
  const media=decoded.mediaFormat==='parts'?await restoreSyntheticLinkedMediaParts(partOptions)
    :await restoreSyntheticLinkedMedia(decoded.media.bytes,decoded.media.sha256,decoded.mediaInput,{readObject,putIfAbsent});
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
  if(records.ok&&requireCompleteIdentityInventory){
    const inventory=await checkSyntheticIdentityInventory(sql,decoded.identities,{complete:true});
    if(!inventory.ok)return {...inventory,objects_created:media.created};
  }
  return records.ok?{...records,objects_verified:media.verified,objects_created:media.created,identity_evidence:decoded.identities}
    :{...records,objects_created:media.created};
}
