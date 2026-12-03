import {createHash} from 'node:crypto';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_PART=UUID.source.slice(1,-1);
const SOURCE_FIELDS=['id','user_id','school_id','text','ai_status','ai_summary','ai_reason','admin_status','created_at','image_paths'];
const FAIL=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const digest=value=>createHash('sha256').update(value,'utf8').digest('hex');
const timestamp=value=>typeof value==='string'&&value.length<=35
  &&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  &&Number.isFinite(Date.parse(value));
function safeImagePath(value,userId){
  return typeof value==='string'&&value.length<=256&&!value.includes('\\')&&!/[\u0000-\u001f\u007f]/.test(value)
    &&new RegExp(`^${userId}/idea_${UUID_PART}\\.(?:jpg|jpeg|png|webp)$`,'i').test(value);
}

// Maps exact public.ideas rows. Student text remains only in the returned
// in-memory plan; no source client, logger, or live-import switch is provided.
export function mapLegacyIdeas(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length<1||sourceRows.length>500||!Array.isArray(profiles))return FAIL('INVALID_IDEA_ROWS');
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)
        ||typeof profile.school_id!=='string'||!profile.school_id.trim()||profile.school_id.length>128
        ||/[\u0000-\u001f\u007f]/.test(profile.school_id)||schoolByUser.has(profile.user_id))return FAIL('INVALID_IDEA_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const seen=new Set(),ideas=[],imageManifest=[];
  for(const source of sourceRows){
    if(!exact(source,SOURCE_FIELDS)||!UUID.test(source.id)||!UUID.test(source.user_id)||seen.has(source.id)
        ||typeof source.school_id!=='string'||!source.school_id.trim()||source.school_id.length>128
        ||/[\u0000-\u001f\u007f]/.test(source.school_id)||schoolByUser.get(source.user_id)!==source.school_id
        ||typeof source.text!=='string'||source.text.length<2||source.text.length>1000
        ||!['approved','pending','rejected'].includes(source.ai_status)
        ||(source.ai_summary!==null&&typeof source.ai_summary!=='string')
        ||(typeof source.ai_summary==='string'&&source.ai_summary.length>4000)
        ||(source.ai_reason!==null&&typeof source.ai_reason!=='string')
        ||(typeof source.ai_reason==='string'&&source.ai_reason.length>4000)
        ||!['new','in_progress','done','rejected'].includes(source.admin_status)
        ||!timestamp(source.created_at)||!Array.isArray(source.image_paths)||source.image_paths.length>3
        ||source.image_paths.some(path=>!safeImagePath(path,source.user_id)))return FAIL('INVALID_IDEA_ROW');
    seen.add(source.id);
    const keyDigests=source.image_paths.map(path=>digest(path));
    // Photos always receive a fresh local review. A prior rejection is retained
    // and cannot be changed to pending by photo import.
    const aiStatus=source.image_paths.length&&source.ai_status!=='rejected'?'pending':source.ai_status;
    ideas.push(Object.freeze({id:source.id,user_id:source.user_id,school_id:source.school_id,text:source.text,
      image_status:'none',ai_status:aiStatus,ai_summary:source.ai_summary??'',ai_reason:source.ai_reason??'',
      admin_status:source.admin_status,created_at:source.created_at}));
    imageManifest.push(Object.freeze({idea_id:source.id,user_id:source.user_id,school_id:source.school_id,
      created_at:source.created_at,source_key_sha256s:Object.freeze(keyDigests)}));
  }
  ideas.sort((a,b)=>a.id.localeCompare(b.id));imageManifest.sort((a,b)=>a.idea_id.localeCompare(b.idea_id));
  return Object.freeze({ok:true,code:'IDEA_MAPPING_READY',ideas:Object.freeze(ideas),
    image_manifest:Object.freeze(imageManifest),live_import_authorized:false});
}
