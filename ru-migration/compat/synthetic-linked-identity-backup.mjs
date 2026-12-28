import {createHash,timingSafeEqual} from 'node:crypto';
import {List} from '@ydbjs/value/list';
import {Text} from '@ydbjs/value/primitive';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';
import {mapLegacyProfileSnapshot,mapLegacyProfileForMigration,legacyProfileStageDigest} from '../app/backend/services/legacy-profile-migration.mjs';

// Offline synthetic evidence only. This module never writes identities or grants roles.
// A restored account must still pass the normal linking proof flow.
const issuer='https://login.yandex.ru';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex=/^[0-9a-f]{64}$/;
const fields=['user_id','school_id','issuer','subject','profile_version','role','active'];
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const hash=b=>createHash('sha256').update(b).digest();
function canonical(rows){
  if(!Array.isArray(rows)||!rows.length||rows.length>10000) return null;
  const users=new Set(),subjects=new Set(),result=[];
  for(const row of rows){
    if(!row||Object.keys(row).length!==fields.length||!fields.every(k=>Object.hasOwn(row,k))
       ||!uuid.test(row.user_id)||typeof row.school_id!=='string'||!/^synthetic-[a-z0-9-]{1,60}$/.test(row.school_id)||row.issuer!==issuer
       ||typeof row.subject!=='string'||!/^9[0-9]{19}$/.test(row.subject)
       ||typeof row.profile_version!=='string'||!hex.test(row.profile_version)
       ||typeof row.active!=='boolean'||!['student','council_member','school_admin'].includes(row.role)||users.has(row.user_id)||subjects.has(row.subject)) return null;
    users.add(row.user_id);subjects.add(row.subject);
    result.push(Object.fromEntries(fields.map(k=>[k,row[k]])));
  }
  return result.sort((a,b)=>a.user_id.localeCompare(b.user_id));
}

// Bound query size while avoiding one round trip per account.
const batchSize=200;
function* batches(users){
  for(let i=0;i<users.length;i+=batchSize)yield users.slice(i,i+batchSize);
}
const userList=users=>new List(...users.map(user=>new Text(user)));
function checkedIds(rows,users){
  if(!Array.isArray(rows))return null;
  const allowed=new Set(users),found=new Set();
  for(const row of rows){
    if(!row||!allowed.has(row.user_id)||found.has(row.user_id))return null;
    found.add(row.user_id);
  }
  return found;
}
export async function readSyntheticLinkedIdentities(sql,users){
  if(typeof sql!=='function'||!Array.isArray(users)||!users.length||users.length>10000
      ||users.some(x=>typeof x!=='string'||!uuid.test(x))||new Set(users).size!==users.length)
    return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
  try{
    const result=[];
    for(const batch of batches(users)){
      const [rows]=await sql`SELECT p.user_id AS user_id,p.school_id AS school_id,p.issuer AS issuer,p.subject AS subject,p.role AS role,p.active AS active,
        p.first_name AS first_name,p.last_name AS last_name,p.class_name AS class_name,p.city AS city,
        p.avatar_url AS avatar_url,p.person_type AS person_type,p.staff_position AS staff_position,
        p.staff_verification_status AS staff_verification_status,
        l.profile_version AS profile_version,l.issuer AS link_issuer,l.subject AS link_subject,
        s.profile_version AS staged_version,s.school_id AS staged_school,s.active AS staged_active,s.ready AS ready
        FROM fam_user_profiles AS p
        INNER JOIN fam_legacy_migration_links AS l ON p.user_id=l.user_id
        INNER JOIN fam_legacy_migration_profiles AS s ON p.user_id=s.user_id
        WHERE p.user_id IN ${userList(batch)};`;
      const found=checkedIds(rows,batch);
      if(!found||found.size!==batch.length)return fail('SYNTHETIC_IDENTITY_LINK_MISSING');
      for(const r of rows){
        if(r.issuer!==r.link_issuer||r.subject!==r.link_subject||r.profile_version!==r.staged_version
            ||r.school_id!==r.staged_school||r.ready!==false)
          return fail('SYNTHETIC_IDENTITY_LINK_CONFLICT_'+[
            r.issuer!==r.link_issuer&&'ISSUER',r.subject!==r.link_subject&&'SUBJECT',
            r.profile_version!==r.staged_version&&'VERSION',r.school_id!==r.staged_school&&'SCHOOL',
            r.ready!==false&&'READY'].filter(Boolean).join('_'));
        // The link's stored version alone cannot prove the live profile still
        // contains the fields that were approved. Never silently back up a
        // modified profile as though it matched the source snapshot.
        // A later disable is reported separately in identity evidence. The
        // source version still binds the original staged active value.
        const mapped=mapLegacyProfileForMigration({id:r.user_id,school_id:r.school_id,role:r.role,active:r.staged_active,
          first_name:r.first_name,last_name:r.last_name,class_name:r.class_name,city:r.city,avatar_url:r.avatar_url,
          person_type:r.person_type,staff_position:r.staff_position,staff_verification_status:r.staff_verification_status},
          {schoolIds:[r.school_id]});
        if(!mapped.ok||legacyProfileStageDigest(mapped.profile,{linkEligible:true})!==r.profile_version)
          return fail('SYNTHETIC_IDENTITY_PROFILE_CONTENT_CONFLICT');
        result.push(Object.fromEntries(fields.map(k=>[k,r[k]])));
      }
    }
    const identities=canonical(result);
    return identities?{ok:true,identities,live_cutover_authorized:false}:fail('INVALID_SYNTHETIC_IDENTITIES');
  }catch{return fail('SYNTHETIC_IDENTITY_READ_FAILED');}
}

// Validate evidence without creating an identity or granting permissions.
// An empty set is meaningful only when the caller has checked the whole scope.
export function validateSyntheticLinkedIdentityEvidence(identities){
  if(Array.isArray(identities)&&identities.length===0)return {ok:true,identities:[],live_cutover_authorized:false};
  const normalized=canonical(identities);
  return normalized?{ok:true,identities:normalized,live_cutover_authorized:false}:fail('INVALID_SYNTHETIC_IDENTITIES');
}

// For an isolated full recovery, scoped lookups alone cannot detect accounts
// left over from another run. Never delete or adopt unexpected identities.
export async function checkSyntheticIdentityInventory(sql,identities,{complete=false}={}){
  const expected=validateSyntheticLinkedIdentityEvidence(identities);
  if(typeof sql!=='function'||!expected.ok||typeof complete!=='boolean')return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
  const allowed=new Set(expected.identities.map(row=>row.user_id));
  try{
    const profiles=(await sql`SELECT user_id FROM fam_user_profiles LIMIT 10001;`)[0];
    const links=(await sql`SELECT user_id FROM fam_legacy_migration_links LIMIT 10001;`)[0];
    for(const rows of [profiles,links]){
      if(!Array.isArray(rows)||rows.length>allowed.size)return fail('SYNTHETIC_IDENTITY_INVENTORY_CONFLICT');
      const seen=new Set();
      for(const row of rows){
        if(!row||Object.keys(row).length!==1||!allowed.has(row.user_id)||seen.has(row.user_id))
          return fail('SYNTHETIC_IDENTITY_INVENTORY_CONFLICT');
        seen.add(row.user_id);
      }
      if(complete&&seen.size!==allowed.size)return fail('SYNTHETIC_IDENTITY_INVENTORY_INCOMPLETE');
    }
    return {ok:true,live_cutover_authorized:false};
  }catch{return fail('SYNTHETIC_IDENTITY_READ_FAILED');}
}

export async function readSyntheticCatalogIdentityEvidence(sql,profilePlan){
  if(typeof sql!=='function'||!Array.isArray(profilePlan?.stage_snapshots)||profilePlan.stage_snapshots.length>10000)
    return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
  const users=profilePlan.stage_snapshots.map(row=>row?.profile?.id);
  if(users.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(users).size!==users.length)
    return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
  try{
    const linked=[];
    for(const batch of batches(users)){
      const [links]=await sql`SELECT user_id FROM fam_legacy_migration_links WHERE user_id IN ${userList(batch)};`;
      const found=checkedIds(links,batch);
      if(!found)return fail('SYNTHETIC_IDENTITY_LINK_CONFLICT');
      linked.push(...found);
      const unlinked=batch.filter(user=>!found.has(user));
      if(unlinked.length){
        const [profiles]=await sql`SELECT user_id FROM fam_user_profiles WHERE user_id IN ${userList(unlinked)};`;
        const existing=checkedIds(profiles,unlinked);
        if(!existing||existing.size)return fail('SYNTHETIC_IDENTITY_UNPROVEN');
      }
    }
    return linked.length?readSyntheticLinkedIdentities(sql,linked)
      :{ok:true,identities:[],live_cutover_authorized:false};
  }catch{return fail('SYNTHETIC_IDENTITY_READ_FAILED');}
}

export function sealSyntheticLinkedIdentities(identities,key){
  const normalized=canonical(identities);
  if(!normalized)return fail('INVALID_SYNTHETIC_IDENTITIES');
  const bytes=Buffer.from(JSON.stringify({version:2,identities:normalized}));
  const sealed=sealSyntheticBackup(bytes,key);
  return sealed.ok?{...sealed,sha256:hash(sealed.bytes).toString('hex')}:sealed;
}
export function openSyntheticLinkedIdentities(bytes,key,sha256){
  if(!Buffer.isBuffer(bytes)||bytes.length>8*1024*1024+64||typeof sha256!=='string'||!hex.test(sha256))
    return fail('INVALID_SYNTHETIC_IDENTITY_BACKUP');
  if(!timingSafeEqual(hash(bytes),Buffer.from(sha256,'hex')))return fail('SYNTHETIC_IDENTITY_DIGEST_MISMATCH');
  const opened=openSyntheticBackup(bytes,key);
  if(!opened.ok)return opened;
  try{
    const env=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if(!env||Object.keys(env).length!==2||env.version!==2)return fail('INVALID_SYNTHETIC_IDENTITY_BACKUP');
    const identities=canonical(env.identities);
    return identities?{ok:true,identities,live_cutover_authorized:false}:fail('INVALID_SYNTHETIC_IDENTITIES');
  }catch{return fail('INVALID_SYNTHETIC_IDENTITY_BACKUP');}
}
export function compareSyntheticLinkedIdentities(expected,actual){
  const a=validateSyntheticLinkedIdentityEvidence(expected),b=validateSyntheticLinkedIdentityEvidence(actual);
  if(!a.ok||!b.ok)return fail('INVALID_SYNTHETIC_IDENTITIES');
  return JSON.stringify(a.identities)===JSON.stringify(b.identities)
    ?{ok:true,count:a.identities.length,live_cutover_authorized:false}:fail('SYNTHETIC_IDENTITY_MISMATCH');
}

// A complete rehearsal must account for every eligible source account, even
// when no listing or message happens to reference it. This check grants no
// identity or role. The independent proof flow must have created each link.
export function checkSyntheticCatalogAccountCoverage(profilePlan, identities) {
  const actual=validateSyntheticLinkedIdentityEvidence(identities);
  if(!actual.ok||!Array.isArray(profilePlan?.stage_snapshots)||profilePlan.stage_snapshots.length>10000)
    return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
  const schools=[...new Set(profilePlan.stage_snapshots.map(s=>s?.profile?.school_id))];
  const expected=new Map(),seen=new Set(),reviewRequired=[];
  for(const snapshot of profilePlan.stage_snapshots){
    const mapped=mapLegacyProfileSnapshot(snapshot?.profile,snapshot?.authStatus,{
      schoolIds:schools,nowSeconds:snapshot?.authStatus?.checkedAt
    });
    if(!mapped.ok||seen.has(mapped.profile.user_id))return fail('INVALID_SYNTHETIC_IDENTITY_SCOPE');
    const profile=mapped.profile;
    seen.add(profile.user_id);
    if(mapped.link_eligible)expected.set(profile.user_id,{school_id:profile.school_id,role:profile.role,
      profile_version:legacyProfileStageDigest(profile,{linkEligible:true})});
    else reviewRequired.push({user_id:profile.user_id,
      reason:profile.active?'source_restricted':'source_inactive'});
  }
  for(const row of actual.identities){
    const wanted=expected.get(row.user_id);
    if(!wanted||!row.active||row.school_id!==wanted.school_id||row.role!==wanted.role
      ||row.profile_version!==wanted.profile_version)return fail('SYNTHETIC_CATALOG_IDENTITY_CONFLICT');
    expected.delete(row.user_id);
  }
  // An unlinked restricted/deleted identity is not evidence that its history
  // can be imported or discarded. Require a separate reviewed disposition.
  return {ok:true,missing_user_ids:[...expected.keys()].sort(),
    review_required:reviewRequired.sort((a,b)=>a.user_id.localeCompare(b.user_id)),live_cutover_authorized:false};
}
