import {toYdbTimestamp} from './notification-read-ydb-import.mjs';
import {prepareIdeaImageImportPlan,importIdeaImagesInTransaction} from './idea-image-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const ideaFields=['id','user_id','school_id','text','image_status','ai_status','ai_summary','ai_reason','admin_status','created_at'];
const errorCode=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};

function prepare(mapped,mediaMapped,maxIdeas=500,maxImages=1500){
  if(!exact(mapped,['ok','code','ideas','image_manifest','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='IDEA_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.ideas)||mapped.ideas.length>maxIdeas
      ||!Array.isArray(mapped.image_manifest)||mapped.image_manifest.length!==mapped.ideas.length)
    return fail('INVALID_IDEA_IMPORT_PLAN');
  const imagePlan=prepareIdeaImageImportPlan(mediaMapped,maxImages);if(!imagePlan.ok)return imagePlan;
  const manifestById=new Map(),ideaById=new Map(),ids=new Set();
  for(const manifest of mapped.image_manifest){
    if(!exact(manifest,['idea_id','user_id','school_id','created_at','source_key_sha256s'])
        ||!UUID.test(manifest.idea_id)||!UUID.test(manifest.user_id)||typeof manifest.school_id!=='string'
        ||!manifest.school_id.trim()||typeof manifest.created_at!=='string'||!Array.isArray(manifest.source_key_sha256s)
        ||manifest.source_key_sha256s.length>3||manifest.source_key_sha256s.some(value=>typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))
        ||manifestById.has(manifest.idea_id))return fail('INVALID_IDEA_IMAGE_MANIFEST');
    manifestById.set(manifest.idea_id,manifest);
  }
  for(const row of mapped.ideas){
    if(!exact(row,ideaFields)||!UUID.test(row.id)||!UUID.test(row.user_id)||typeof row.school_id!=='string'
        ||!row.school_id.trim()||typeof row.text!=='string'||row.text.length<2||row.text.length>1000
        ||row.image_status!=='none'||!['approved','pending','rejected'].includes(row.ai_status)
        ||typeof row.ai_summary!=='string'||typeof row.ai_reason!=='string'
        ||!['new','in_progress','done','rejected'].includes(row.admin_status))return fail('INVALID_IDEA_IMPORT_ROW');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_IDEA_IMPORT_ROW');}
    const manifest=manifestById.get(row.id);
    if(!manifest||manifest.user_id!==row.user_id||manifest.school_id!==row.school_id||manifest.created_at!==row.created_at)
      return fail('IDEA_IMPORT_RELATION_MISMATCH');
    ids.add(row.id);ideaById.set(row.id,row);
  }
  if(ids.size!==mapped.ideas.length||manifestById.size!==ids.size)return fail('DUPLICATE_IDEA_IMPORT_ID');
  const integrityBySource=new Map();
  for(const integrity of mediaMapped.image_integrity){
    const key=`${integrity.idea_id}:${integrity.image_index}`;
    if(integrityBySource.has(key))return fail('DUPLICATE_IDEA_MEDIA_INTEGRITY');
    integrityBySource.set(key,integrity);
  }
  const expectedSources=new Set();
  for(const [ideaId,manifest] of manifestById){
    const images=imagePlan.imagesByIdea.get(ideaId)??[];
    if(images.length!==manifest.source_key_sha256s.length)return fail('IDEA_MEDIA_COUNT_MISMATCH');
    for(let index=0;index<images.length;index++){
      const image=images[index],sourceKey=`${ideaId}:${index}`,integrity=integrityBySource.get(sourceKey);
      if(image.image_index!==index||image.idea_id!==ideaId||image.user_id!==manifest.user_id
          ||image.school_id!==manifest.school_id||image.created_at!==manifest.created_at
          ||!integrity||integrity.source_key_sha256!==manifest.source_key_sha256s[index])
        return fail('IDEA_MEDIA_SOURCE_RELATION_MISMATCH');
      expectedSources.add(sourceKey);
    }
  }
  if(expectedSources.size!==integrityBySource.size||imagePlan.imagesByIdea.size!==[...manifestById.values()].filter(row=>row.source_key_sha256s.length).length)
    return fail('IDEA_MEDIA_MANIFEST_MISMATCH');
  return {ok:true,ideas:mapped.ideas,imagePlan,mediaMapped};
}

// Imports idea text, moderation state, photo links and media rows in one YDB
// transaction. Source reads and object copying happen in separate explicit stages.
export function createIdeaYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid idea query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  async function checkIdea(tx,row,hasImages){
    const createdAt=toYdbTimestamp(row.created_at);
    const state=hasImages
      ?row.ai_status==='rejected'
        ?await tx`SELECT (image_status = 'none' OR image_status = 'pending' OR image_status = 'approved') AS valid_image,
            (ai_status = 'rejected') AS valid_ai
            FROM fam_ideas WHERE id = ${row.id} AND user_id = ${row.user_id} AND school_id = ${row.school_id}
              AND text = ${row.text} AND ai_summary = ${row.ai_summary} AND ai_reason = ${row.ai_reason}
              AND admin_status = ${row.admin_status} AND created_at = Unwrap(CAST(${createdAt} AS Timestamp)) LIMIT 2;`
        :await tx`SELECT (image_status = 'none' OR image_status = 'pending' OR image_status = 'approved') AS valid_image,
            (ai_status = 'pending' OR ai_status = 'approved' OR ai_status = 'rejected') AS valid_ai
            FROM fam_ideas WHERE id = ${row.id} AND user_id = ${row.user_id} AND school_id = ${row.school_id}
              AND text = ${row.text} AND ai_summary = ${row.ai_summary} AND ai_reason = ${row.ai_reason}
              AND admin_status = ${row.admin_status} AND created_at = Unwrap(CAST(${createdAt} AS Timestamp)) LIMIT 2;`
      :await tx`SELECT (image_status = 'none') AS valid_image,(ai_status = ${row.ai_status}) AS valid_ai
          FROM fam_ideas WHERE id = ${row.id} AND user_id = ${row.user_id} AND school_id = ${row.school_id}
            AND text = ${row.text} AND ai_summary = ${row.ai_summary} AND ai_reason = ${row.ai_reason}
            AND admin_status = ${row.admin_status} AND created_at = Unwrap(CAST(${createdAt} AS Timestamp)) LIMIT 2;`;
    const matches=rows(state);
    return matches.length===1&&matches[0].valid_image===true&&matches[0].valid_ai===true;
  }
  return Object.freeze({async importBatch(mapped,mediaMapped){
    const plan=prepare(mapped,mediaMapped);if(!plan.ok)return plan;
    if(!plan.ideas.length)return fail('EMPTY_IDEA_IMPORT');
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of plan.ideas){
        const targetProfile=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
        if(targetProfile.length!==1||targetProfile[0].school_id!==row.school_id)abort('IDEA_TARGET_PROFILE_MISSING_OR_CONFLICT');
        const existing=rows(await tx`SELECT id FROM fam_ideas WHERE id = ${row.id} LIMIT 2;`);
        if(existing.length>1)abort('IDEA_TARGET_DUPLICATE');
        const hasImages=plan.imagePlan.imagesByIdea.has(row.id);
        if(existing.length){
          if(!await checkIdea(tx,row,hasImages))abort('IDEA_TARGET_CONFLICT');
          unchanged++;continue;
        }
        const createdAt=toYdbTimestamp(row.created_at);
        await tx`INSERT INTO fam_ideas (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
          VALUES (${row.id},${row.user_id},${row.school_id},${row.text},${row.image_status},${row.ai_status},
            ${row.ai_summary},${row.ai_reason},${row.admin_status},Unwrap(CAST(${createdAt} AS Timestamp)));`;
        if(!await checkIdea(tx,row,false))throw Error('idea content import postcondition failed');
        inserted++;
      }
      let insertedImages=0,unchangedImages=0;
      if(plan.imagePlan.imagesByIdea.size){
        const linked=await importIdeaImagesInTransaction(tx,plan.mediaMapped,plan.imagePlan);
        if(linked.ok!==true)abort(linked.code??'IDEA_MEDIA_IMPORT_FAILED');
        insertedImages=linked.inserted_images;unchangedImages=linked.unchanged_images;
      }
      return {ok:true,code:'IDEA_BATCH_IMPORTED',inserted,unchanged,
        inserted_images:insertedImages,unchanged_images:unchangedImages,live_import_authorized:false};
    });}catch(error){return fail(errorCode(error)??'IDEA_IMPORT_ROLLED_BACK');}
  }});
}

export const validateFullIdeaImportPlan = (content,media) => prepare(content,media,10000,30000);
