import { createHash } from 'node:crypto';

// Isolated migration primitive. No runtime route or database write. Do not use untrusted browser data.
export const LEGACY_PROFILE_FIELDS=Object.freeze(['user_id','school_id','role','active','first_name','last_name','class_name','city','avatar_url','person_type','staff_position','staff_verification_status']);
export function legacyProfileStageDigest(profile,{linkEligible}={}) {
  if(!profile||typeof profile!=='object'||Array.isArray(profile)||Object.keys(profile).length!==LEGACY_PROFILE_FIELDS.length||!LEGACY_PROFILE_FIELDS.every(k=>Object.hasOwn(profile,k)))throw new TypeError('invalid staged profile');
  if(linkEligible!==undefined&&typeof linkEligible!=='boolean')throw new TypeError('invalid link eligibility');
  return createHash('sha256').update(JSON.stringify([linkEligible===undefined?'fam-ru-legacy-profile-v1':'fam-ru-legacy-profile-v2',
    ...LEGACY_PROFILE_FIELDS.map(key=>profile[key]),...(linkEligible===undefined?[]:[linkEligible])])).digest('hex');
}
const exactFields=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key));
const freshStatus=(checkedAt,nowSeconds)=>Number.isSafeInteger(checkedAt)&&checkedAt>=0&&checkedAt<=nowSeconds&&nowSeconds-checkedAt<=300;
const authTimestamp=value=>{
  if(typeof value!=='string'||!/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
  const parsed=Date.parse(value),date=new Date(`${value.slice(0,10)}T00:00:00.000Z`);
  return Number.isFinite(parsed)&&Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value.slice(0,10)?parsed:null;
};

// Metadata-only status projection. Deleted/anonymous users remain inactive;
// temporary bans prevent linking now but do not erase the underlying profile.
export function resolveLegacyAuthStatus(authUser,{nowSeconds}={}) {
  if(!exactFields(authUser,['deletedAt','bannedUntil','isAnonymous','checkedAt'])
      ||!Number.isSafeInteger(nowSeconds)||nowSeconds<0||!freshStatus(authUser.checkedAt,nowSeconds)
      ||(authUser.deletedAt!==null&&authTimestamp(authUser.deletedAt)===null)
      ||(authUser.bannedUntil!==null&&authTimestamp(authUser.bannedUntil)===null)
      ||typeof authUser.isAnonymous!=='boolean')return {ok:false,code:'INVALID_AUTH_STATUS_SNAPSHOT'};
  const profileActive=authUser.deletedAt===null&&authUser.isAnonymous===false;
  const banActive=authUser.bannedUntil!==null&&authTimestamp(authUser.bannedUntil)>nowSeconds*1000;
  return Object.freeze({ok:true,profileActive,linkEligible:profileActive&&!banActive,live_import_authorized:false});
}
const PROFILE_SOURCE_FIELDS=Object.freeze(['id','school_id','role','first_name','last_name','class_name','city','avatar_url','person_type','staff_position','staff_verification_status']);
// Derives the target profile's active bit from separate auth metadata rather
// than accepting it from public.profiles or browser-supplied profile fields.
export function mapLegacyProfileSnapshot(sourceProfile,authUser,{nowSeconds,schoolIds}={}) {
  if(!exactFields(sourceProfile,PROFILE_SOURCE_FIELDS))return {ok:false,code:'INVALID_PROFILE_SNAPSHOT'};
  const status=resolveLegacyAuthStatus(authUser,{nowSeconds});
  if(!status.ok)return status;
  const result=mapLegacyProfileForMigration({...sourceProfile,active:status.profileActive},{schoolIds});
  if(!result.ok)return result;
  return Object.freeze({ok:true,profile:result.profile,link_eligible:status.linkEligible,live_import_authorized:false});
}
const DEFAULT_SCHOOLS=Object.freeze(['lyceum_3','gymnasium_4']);
export function mapLegacyProfileForMigration(input,{schoolIds=DEFAULT_SCHOOLS}={}) {
  const fail=code=>({ok:false,code});
  // This is a normalized, operator-reviewed source snapshot, not a browser payload.
  const fields=['id','school_id','role','active','first_name','last_name','class_name','city','avatar_url','person_type','staff_position','staff_verification_status'];
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length!==fields.length || !fields.every(k=>Object.hasOwn(input,k))) return fail('INVALID_PROFILE_FIELDS');
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if(typeof input.id!=='string'||!uuid.test(input.id)||input.id.toLowerCase()!==input.id)return fail('INVALID_LEGACY_ID');
  if(!Array.isArray(schoolIds)||!schoolIds.length||schoolIds.some(id=>typeof id!=='string'||!id.trim())
      ||!schoolIds.includes(input.school_id)||!['student','council_member','school_admin'].includes(input.role)||typeof input.active!=='boolean')return fail('INVALID_PROFILE_AUTHORITY');
  const nullableText=(x,max)=>x===null||(typeof x==='string'&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x));
  if(!nullableText(input.first_name,80)||!nullableText(input.last_name,80)||!nullableText(input.city,120)||!nullableText(input.staff_position,100))return fail('INVALID_PROFILE_TEXT');
  if(!['student','school_staff','parent'].includes(input.person_type)||!['not_required','pending','approved','rejected'].includes(input.staff_verification_status))return fail('INVALID_PERSON_TYPE');
  if(input.class_name!==null&&input.class_name!==''&&(typeof input.class_name!=='string'||!/^(?:[5-9]|1[01])[АБВГК]$/u.test(input.class_name)))return fail('INVALID_CLASS');
  if(input.person_type!=='student'&&input.class_name!==null&&input.class_name!=='')return fail('PERSON_TYPE_CLASS_CONFLICT');
  if(input.person_type==='school_staff'){
    if(typeof input.staff_position!=='string'||!input.staff_position.trim()||input.staff_verification_status==='not_required')return fail('STAFF_REVIEW_REQUIRED');
  }else if((input.staff_position!==null&&input.staff_position!=='')||input.staff_verification_status!=='not_required'){
    return fail('STAFF_REVIEW_REQUIRED');
  }
  // A nonempty old avatar cannot safely be carried over as a public URL or dropped silently.
  if(input.avatar_url!==null&&input.avatar_url!=='')return fail('AVATAR_RECONCILIATION_REQUIRED');
  const {id,...rest}=input;
  // No issuer or subject: the result is a staged profile, not a login-enabled account.
  return {ok:true,profile:Object.freeze({user_id:id,...rest})};
}
