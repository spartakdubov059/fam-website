import { createHash } from 'node:crypto';
import { legacyProfileStageDigest, mapLegacyProfileForMigration, mapLegacyProfileSnapshot } from '../app/backend/services/legacy-profile-migration.mjs';
// Disposable synthetic rehearsal only. No real exporter, provider credentials, or live route.
const fail = code => ({ok:false,code});
const fields = Object.freeze(['user_id','school_id','role','active','first_name','last_name','class_name','city','avatar_url','person_type','staff_position','staff_verification_status']);
const PROFILE_STAGE_CHUNK_SIZE=25,MAX_PROFILE_STAGE_ROWS=10000;
const HEX_SHA256=/^[a-f0-9]{64}$/;
const jsonDigest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nullable = new Set(['first_name','last_name','class_name','city','avatar_url','staff_position']);
const versionOf = (row,linkEligible) => legacyProfileStageDigest(row,{linkEligible});
const ordinary = row => row.role==='student' && row.person_type==='student'
  && row.staff_verification_status==='not_required' && (row.staff_position===null || row.staff_position==='');
const readyForOrdinaryLink = row => row.active && row.link_eligible && ordinary(row);
const sameProfileFields = (old,row) => fields.every(k=>(nullable.has(k)?old[k]??null:old[k])===row[k]);
const storedProfile = row => Object.fromEntries(fields.map(key=>[key,nullable.has(key)?row[key]??null:row[key]]));
const storedDigestValid = row => typeof row.link_eligible==='boolean'&&
  legacyProfileStageDigest(storedProfile(row),{linkEligible:row.link_eligible})===row.profile_version;
export function prepareSyntheticProfileBatch(input) {
  if(!Array.isArray(input)||input.length===0||input.length>25)return fail('INVALID_BATCH');
  const seen=new Set(),profiles=[];
  for(const source of input){
    const mapped=mapLegacyProfileForMigration(source);
    if(!mapped.ok)return fail(mapped.code);
    const row=mapped.profile;
    if(!/^edededed-eded-4ded-8ded-edededed[0-9a-f]{4}$/.test(row.user_id))return fail('NON_SYNTHETIC_UUID');
    if(!['Synthetic',null,''].includes(row.first_name)||!['Migration',null,''].includes(row.last_name)||
       !['Synthetic staff',null,''].includes(row.staff_position)||![null,''].includes(row.city))return fail('NON_SYNTHETIC_PROFILE');
    if(seen.has(row.user_id))return fail('DUPLICATE_BATCH_UUID');
    seen.add(row.user_id);
    profiles.push(Object.freeze({...row,profile_version:versionOf(row,row.active),link_eligible:row.active}));
  }
  return {ok:true,profiles:Object.freeze(profiles.sort((a,b)=>a.user_id.localeCompare(b.user_id)))};
}
function createProfileStageRepository(sql,prepareBatch,successCode) {
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid query result');return result[0];};
  return Object.freeze({
    async stageBatch(input) {
      let batch;
      try {batch=prepareBatch(input);}catch{return fail('INVALID_BATCH');}
      if(!batch.ok)return batch;
      try{
        return await sql.begin(async tx=>{
          const inserts=[],eligibilityUpdates=[];
          // Validate the complete batch before inserting any row.
          for(const row of batch.profiles){
            const existing=rows(await tx`SELECT * FROM fam_legacy_migration_profiles WHERE user_id = ${row.user_id};`);
            if(existing.length>1)return fail('STAGING_CONFLICT');
            if(existing.length===1){
              if(!storedDigestValid(existing[0])||!sameProfileFields(existing[0],row))return fail('STAGING_CONFLICT');
              if(existing[0].profile_version!==row.profile_version){
                if(existing[0].link_eligible===row.link_eligible)return fail('STAGING_CONFLICT');
                const linked=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 1;`).length||
                  rows(await tx`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${row.user_id} LIMIT 1;`).length;
                if(!linked){
                  eligibilityUpdates.push({previousVersion:existing[0].profile_version,row});
                }
              }
              // Never reset readiness after a successful link.
              continue;
            }
            if(rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 1;`).length||
               rows(await tx`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${row.user_id} LIMIT 1;`).length||
               rows(await tx`SELECT user_id FROM fam_account_deletion_jobs WHERE user_id = ${row.user_id} LIMIT 1;`).length)return fail('STAGING_CONFLICT');
            inserts.push(row);
          }
          // Finish all validation before changing eligibility, consuming proofs or inserting rows.
          for(const {previousVersion,row} of eligibilityUpdates){
            // A fresh auth-status snapshot invalidates outstanding proofs whenever
            // temporary link eligibility changes. A linked account is immutable.
            await tx`UPDATE fam_legacy_migration_challenges SET consumed = true
              WHERE user_id = ${row.user_id} AND profile_version = ${previousVersion} AND consumed = false;`;
            await tx`UPDATE fam_legacy_migration_profiles SET profile_version = ${row.profile_version},
              link_eligible = ${row.link_eligible}, ready = ${readyForOrdinaryLink(row)}
              WHERE user_id = ${row.user_id} AND profile_version = ${previousVersion};`;
            const refreshed=rows(await tx`SELECT profile_version, ready, link_eligible FROM fam_legacy_migration_profiles WHERE user_id = ${row.user_id};`);
            if(refreshed.length!==1||refreshed[0].profile_version!==row.profile_version||
              refreshed[0].ready!==(readyForOrdinaryLink(row))||refreshed[0].link_eligible!==row.link_eligible)
              throw Error('eligibility refresh postcondition failed');
          }
          for(const row of inserts){
            await tx`INSERT INTO fam_legacy_migration_profiles
              (user_id, profile_version, ready, link_eligible, school_id, role, active, first_name, last_name, class_name, city, avatar_url,
                person_type, staff_position, staff_verification_status)
              VALUES (${row.user_id}, ${row.profile_version}, ${readyForOrdinaryLink(row)}, ${row.link_eligible},
                ${row.school_id}, ${row.role}, ${row.active},
                IF(${row.first_name===null}, NULL, ${row.first_name??''}),
                IF(${row.last_name===null}, NULL, ${row.last_name??''}),
                IF(${row.class_name===null}, NULL, ${row.class_name??''}),
                IF(${row.city===null}, NULL, ${row.city??''}),
                IF(${row.avatar_url===null}, NULL, ${row.avatar_url??''}),
                ${row.person_type}, IF(${row.staff_position===null}, NULL, ${row.staff_position??''}),
                ${row.staff_verification_status});`;
            const stored=rows(await tx`SELECT * FROM fam_legacy_migration_profiles WHERE user_id = ${row.user_id};`);
            if(stored.length!==1||!storedDigestValid(stored[0])||!sameProfileFields(stored[0],row)||
              stored[0].ready!==(readyForOrdinaryLink(row))||
              stored[0].link_eligible!==row.link_eligible)throw Error('staging postcondition failed');
          }
          return {ok:true,code:successCode,inserted:inserts.length,unchanged:batch.profiles.length-inserts.length};
        });
      }catch{return fail('STAGING_UNAVAILABLE');}
    }
  });
}

export function createSyntheticProfileStageRepository(sql) {
  return createProfileStageRepository(sql,prepareSyntheticProfileBatch,'SYNTHETIC_BATCH_STAGED');
}

export function prepareLegacyProfileStageBatch(input,{schoolIds,nowSeconds}={}) {
  if(!Array.isArray(input)||input.length===0||input.length>25||!Array.isArray(schoolIds)||schoolIds.length===0||
     !Number.isSafeInteger(nowSeconds)||nowSeconds<0)return fail('INVALID_BATCH');
  const seen=new Set(),profiles=[];
  for(const snapshot of input){
    if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||
       ![2,3].includes(Object.keys(snapshot).length)||!Object.hasOwn(snapshot,'profile')||!Object.hasOwn(snapshot,'authStatus')||
       Object.keys(snapshot).some(key=>!['profile','authStatus','authorityReviewRequired'].includes(key))||
       (Object.hasOwn(snapshot,'authorityReviewRequired')&&typeof snapshot.authorityReviewRequired!=='boolean'))
      return fail('INVALID_AUTH_STATUS_SNAPSHOT');
    const mapped=mapLegacyProfileSnapshot(snapshot.profile,snapshot.authStatus,{schoolIds,nowSeconds});
    if(!mapped.ok)return fail(mapped.code);
    const row=mapped.profile;
    const authorityReviewImplied=row.role!=='student'||row.person_type!=='student'||row.staff_verification_status!=='not_required'
      ||(row.staff_position!==null&&row.staff_position!=='');
    const authorityReviewRequired=Object.hasOwn(snapshot,'authorityReviewRequired')
      ?snapshot.authorityReviewRequired:authorityReviewImplied;
    if(authorityReviewRequired!==authorityReviewImplied)return fail('PROFILE_ROLE_AUTHORITY_REVIEW_REQUIRED');
    if(seen.has(row.user_id))return fail('DUPLICATE_BATCH_UUID');
    seen.add(row.user_id);
    // Auth eligibility records account status only. Elevated profiles still
    // require an independently signed approval at both challenge and link.
    const linkEligible=mapped.link_eligible;
    profiles.push(Object.freeze({...row,profile_version:versionOf(row,linkEligible),link_eligible:linkEligible}));
  }
  return {ok:true,profiles:Object.freeze(profiles.sort((a,b)=>a.user_id.localeCompare(b.user_id)))};
}

// Stages a reviewed, normalized snapshot only. It has no source exporter, identity,
// credential, route, or cutover authority; school IDs must come from reviewed metadata.
export function createLegacyProfileStageRepository(sql,{schoolIds,nowSeconds=()=>Math.floor(Date.now()/1000)}={}) {
  return createProfileStageRepository(sql,input=>prepareLegacyProfileStageBatch(input,{
    schoolIds,nowSeconds:typeof nowSeconds==='function'?nowSeconds():nowSeconds,
  }),'LEGACY_PROFILE_BATCH_STAGED');
}

// Replays a complete, digest-bound exporter package into the restricted staging
// table in bounded transactions. It never creates a login-enabled user profile.
export async function stageLegacyProfileExport({exported,repository,schoolIds,nowSeconds=()=>Math.floor(Date.now()/1000)}={}){
  let serialized,snapshots;
  try{
    if(exported?.ok!==true||exported.code!=='LEGACY_PROFILES_EXPORTED'||exported.live_import_authorized!==false
        ||!Array.isArray(exported.stage_snapshots)||exported.stage_snapshots.length>MAX_PROFILE_STAGE_ROWS
        ||exported.row_count!==exported.stage_snapshots.length||!HEX_SHA256.test(exported.source_digest||'')
        ||!HEX_SHA256.test(exported.stage_manifest_sha256||'')
        ||jsonDigest(exported.stage_snapshots)!==exported.stage_manifest_sha256
        ||typeof repository?.stageBatch!=='function'||!Array.isArray(schoolIds)||schoolIds.length===0
        ||typeof nowSeconds!=='function')return fail('INVALID_PROFILE_STAGE_PACKAGE');
    serialized=JSON.stringify(exported.stage_snapshots);
    snapshots=JSON.parse(serialized);
  }catch{return fail('INVALID_PROFILE_STAGE_PACKAGE');}
  let checkedAt;
  try{checkedAt=nowSeconds();}catch{return fail('INVALID_PROFILE_STAGE_CONFIG');}
  if(!Number.isSafeInteger(checkedAt)||checkedAt<0)return fail('INVALID_PROFILE_STAGE_CONFIG');

  const chunks=[];const seen=new Set();
  for(let offset=0;offset<snapshots.length;offset+=PROFILE_STAGE_CHUNK_SIZE){
    const chunk=snapshots.slice(offset,offset+PROFILE_STAGE_CHUNK_SIZE);
    const plan=prepareLegacyProfileStageBatch(chunk,{schoolIds,nowSeconds:checkedAt});
    if(!plan.ok)return fail(plan.code);
    for(const profile of plan.profiles){
      if(seen.has(profile.user_id))return fail('DUPLICATE_PROFILE_STAGE_UUID');
      seen.add(profile.user_id);
    }
    chunks.push(chunk);
  }
  if(!chunks.length)return Object.freeze({ok:true,code:'LEGACY_PROFILE_STAGE_NOOP',inserted:0,unchanged:0,
    completed_chunks:0,stage_manifest_sha256:exported.stage_manifest_sha256,live_import_authorized:false});

  let inserted=0,unchanged=0,completedChunks=0;
  for(const chunk of chunks){
    let result;
    try{result=await repository.stageBatch(chunk);}catch{result=fail('STAGING_UNAVAILABLE');}
    if(result?.ok!==true||!Number.isSafeInteger(result.inserted)||result.inserted<0
        ||!Number.isSafeInteger(result.unchanged)||result.unchanged<0
        ||result.inserted+result.unchanged!==chunk.length){
      return Object.freeze({ok:false,code:result?.code??'PROFILE_STAGE_WRITE_FAILED',
        completed_chunks:completedChunks,inserted,unchanged,resume_supported:completedChunks>0,
        reexport_if_auth_snapshot_stale:true,
        stage_manifest_sha256:exported.stage_manifest_sha256,live_import_authorized:false});
    }
    inserted+=result.inserted;unchanged+=result.unchanged;completedChunks++;
  }
  return Object.freeze({ok:true,code:'LEGACY_PROFILE_STAGE_DONE',inserted,unchanged,completed_chunks:completedChunks,
    stage_manifest_sha256:exported.stage_manifest_sha256,live_import_authorized:false});
}
