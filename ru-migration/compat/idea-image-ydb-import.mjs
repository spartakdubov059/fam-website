const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};
const TARGET_IMAGE_FIELDS=['idea_id','image_index','object_key','user_id','school_id','created_at'];
const TARGET_MEDIA_FIELDS=['object_key','user_id','created_at','status','claim_token','claim_until'];
const uuidLike=value=>typeof value==='string'&&UUID.test(value);
const validTimestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  &&Number.isFinite(Date.parse(value));
const safeTargetKey=(key,userId)=>typeof key==='string'
  &&new RegExp(`^pending/${userId}/${UUID.source.slice(1,-1)}\\.webp$`,'i').test(key);

export function prepareIdeaImageImportPlan(mapped,maxImages=1500){
  if(!exact(mapped,['ok','code','idea_images','pending_media','idea_review_states','image_integrity','live_import_authorized'])
      ||mapped.ok!==true||mapped.live_import_authorized!==false||mapped.code!=='IDEA_IMAGE_MAPPING_READY'
      ||!Array.isArray(mapped.idea_images)||!Array.isArray(mapped.pending_media)||!Array.isArray(mapped.idea_review_states)
      ||!Array.isArray(mapped.image_integrity)||mapped.idea_images.length>maxImages
      ||mapped.pending_media.length!==mapped.idea_images.length||mapped.image_integrity.length!==mapped.idea_images.length)
    return fail('INVALID_IDEA_IMAGE_IMPORT_PLAN');
  const mediaByKey=new Map(),integrityByKey=new Map(),imagesByIdea=new Map(),keys=new Set();
  for(const row of mapped.pending_media){
    if(!exact(row,TARGET_MEDIA_FIELDS)||!uuidLike(row.user_id)||!safeTargetKey(row.object_key,row.user_id)
        ||!['linked'].includes(row.status)||row.claim_token!==''||!validTimestamp(row.created_at)
        ||row.claim_until!==row.created_at||mediaByKey.has(row.object_key))return fail('INVALID_IDEA_IMAGE_MEDIA_PLAN');
    mediaByKey.set(row.object_key,row);
  }
  for(const row of mapped.image_integrity){
    if(!exact(row,['idea_id','image_index','object_key','source_key_sha256','source_sha256','target_sha256','byte_length'])
        ||!uuidLike(row.idea_id)||!Number.isInteger(row.image_index)||row.image_index<0||row.image_index>2
        ||typeof row.object_key!=='string'||!/^[a-f0-9]{64}$/.test(row.source_key_sha256)
        ||!/^[a-f0-9]{64}$/.test(row.source_sha256)
        ||!/^[a-f0-9]{64}$/.test(row.target_sha256)||!Number.isSafeInteger(row.byte_length)||row.byte_length<1
        ||integrityByKey.has(row.object_key))return fail('INVALID_IDEA_IMAGE_INTEGRITY_PLAN');
    integrityByKey.set(row.object_key,row);
  }
  for(const row of mapped.idea_images){
    if(!exact(row,TARGET_IMAGE_FIELDS)||!uuidLike(row.idea_id)||!uuidLike(row.user_id)
        ||!Number.isInteger(row.image_index)||row.image_index<0||row.image_index>2
        ||!safeTargetKey(row.object_key,row.user_id)||typeof row.school_id!=='string'||!row.school_id.trim()
        ||!validTimestamp(row.created_at)||keys.has(row.object_key))
      return fail('INVALID_IDEA_IMAGE_TARGET_PLAN');
    const media=mediaByKey.get(row.object_key),integrity=integrityByKey.get(row.object_key);
    if(!media||!integrity||media.user_id!==row.user_id||media.created_at!==row.created_at
        ||integrity.idea_id!==row.idea_id||integrity.image_index!==row.image_index)return fail('IDEA_IMAGE_PLAN_RELATION_MISMATCH');
    keys.add(row.object_key);
    const rows=imagesByIdea.get(row.idea_id)??[];rows.push(row);imagesByIdea.set(row.idea_id,rows);
  }
  if(keys.size!==mapped.idea_images.length||mediaByKey.size!==keys.size||integrityByKey.size!==keys.size)return fail('IDEA_IMAGE_PLAN_ROW_COUNT_MISMATCH');
  for(const rows of imagesByIdea.values()){
    rows.sort((a,b)=>a.image_index-b.image_index);
    if(rows.some((row,index)=>row.image_index!==index)||new Set(rows.map(row=>row.user_id)).size!==1
        ||new Set(rows.map(row=>row.school_id)).size!==1)return fail('IDEA_IMAGE_PLAN_INDEX_MISMATCH');
  }
  if(mapped.idea_review_states.length!==imagesByIdea.size)return fail('IDEA_IMAGE_REVIEW_STATE_MISMATCH');
  const reviewIds=new Set();
  for(const state of mapped.idea_review_states){
    if(!exact(state,['idea_id','image_status','ai_status'])||!imagesByIdea.has(state.idea_id)
        ||state.image_status!=='pending'||!['pending','rejected'].includes(state.ai_status)
        ||reviewIds.has(state.idea_id))return fail('IDEA_IMAGE_REVIEW_STATE_MISMATCH');
    reviewIds.add(state.idea_id);
  }
  return {ok:true,imagesByIdea,mediaByKey};
}

// Transactionally links previously copied private objects. Callers that also
// write idea content can use the same transaction so rows and media links commit together.
export async function importIdeaImagesInTransaction(tx,mapped,plan=prepareIdeaImageImportPlan(mapped)){
  if(!plan.ok)return plan;
  if(!mapped.idea_images.length)return {...fail('EMPTY_IDEA_IMAGE_IMPORT'),live_import_authorized:false};
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  let insertedImages=0,unchangedImages=0;
  for(const [ideaId,expected] of plan.imagesByIdea){
    const first=expected[0];
    const ideaRows=rows(await tx`SELECT user_id,school_id,image_status,ai_status FROM fam_ideas WHERE id = ${ideaId} LIMIT 2;`);
    if(ideaRows.length!==1||ideaRows[0].user_id!==first.user_id||ideaRows[0].school_id!==first.school_id)
      abort('IDEA_IMAGE_TARGET_OWNER_MISMATCH');
    const existing=rows(await tx`SELECT image_index,object_key,user_id,school_id FROM fam_idea_images WHERE idea_id = ${ideaId};`);
    if(existing.length){
      const normalized=existing.map(row=>({...row,image_index:Number(row.image_index)})).sort((a,b)=>a.image_index-b.image_index);
      if(normalized.length!==expected.length||normalized.some((row,index)=>{
        const desired=expected[index];return row.image_index!==desired.image_index||row.object_key!==desired.object_key
          ||row.user_id!==desired.user_id||row.school_id!==desired.school_id;
      }))abort('IDEA_IMAGE_TARGET_CONFLICT');
      if(!['pending','approved'].includes(ideaRows[0].image_status)||!['pending','approved','rejected'].includes(ideaRows[0].ai_status))
        abort('IDEA_IMAGE_TARGET_STATE_CONFLICT');
      for(const image of expected){
        const media=rows(await tx`SELECT user_id,status FROM fam_pending_media WHERE object_key = ${image.object_key} LIMIT 2;`);
        if(media.length!==1||media[0].user_id!==image.user_id||media[0].status!=='linked')abort('IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
      }
      unchangedImages+=expected.length;continue;
    }
    if(ideaRows[0].image_status!=='none'||!['pending','approved','rejected'].includes(ideaRows[0].ai_status))
      abort('IDEA_IMAGE_TARGET_STATE_CONFLICT');
    for(const image of expected){
      const media=plan.mediaByKey.get(image.object_key);
      const existingMedia=rows(await tx`SELECT user_id,status FROM fam_pending_media WHERE object_key = ${image.object_key} LIMIT 2;`);
      if(existingMedia.length){
        if(existingMedia.length!==1||existingMedia[0].user_id!==image.user_id||existingMedia[0].status!=='pending')
          abort('IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
        const listingRefs=rows(await tx`SELECT id FROM fam_listings WHERE image_key = ${image.object_key} LIMIT 1;`);
        const ideaRefs=rows(await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${image.object_key} LIMIT 1;`);
        if(listingRefs.length||ideaRefs.length)abort('IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
        await tx`UPDATE fam_pending_media SET status = 'linked', claim_token = '', claim_until = CAST(${media.claim_until} AS Timestamp)
          WHERE object_key = ${image.object_key} AND user_id = ${image.user_id} AND status = 'pending';`;
      }else{
        await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
          VALUES (${media.object_key},${media.user_id},Unwrap(CAST(${media.created_at} AS Timestamp)),'linked','',Unwrap(CAST(${media.claim_until} AS Timestamp)));`;
      }
      await tx`INSERT INTO fam_idea_images (idea_id,image_index,object_key,user_id,school_id,created_at)
        VALUES (${image.idea_id},Unwrap(CAST(${image.image_index} AS Uint32)),${image.object_key},${image.user_id},${image.school_id},Unwrap(CAST(${image.created_at} AS Timestamp)));`;
      insertedImages++;
    }
    await tx`UPDATE fam_ideas SET image_status = 'pending' WHERE id = ${ideaId} AND image_status = 'none';`;
    if(ideaRows[0].ai_status!=='rejected')
      await tx`UPDATE fam_ideas SET ai_status = 'pending' WHERE id = ${ideaId} AND ai_status != 'rejected';`;
    const confirmed=rows(await tx`SELECT image_status,ai_status FROM fam_ideas WHERE id = ${ideaId} LIMIT 1;`);
    const expectedAiStatus=ideaRows[0].ai_status==='rejected'?'rejected':'pending';
    if(confirmed.length!==1||confirmed[0].image_status!=='pending'||confirmed[0].ai_status!==expectedAiStatus)throw Error('idea review state postcondition failed');
  }
  return {ok:true,code:'IDEA_IMAGE_BATCH_IMPORTED',inserted_images:insertedImages,
    unchanged_images:unchangedImages,live_import_authorized:false};
}

export function createIdeaImageYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  return Object.freeze({
    async importBatch(mapped){
      const plan=prepareIdeaImageImportPlan(mapped);if(!plan.ok)return plan;
      if(!mapped.idea_images.length)return {...fail('EMPTY_IDEA_IMAGE_IMPORT'),live_import_authorized:false};
      try{return await sql.begin(tx=>importIdeaImagesInTransaction(tx,mapped,plan));}
      catch(error){return fail(importCodeOf(error)??'IDEA_IMAGE_IMPORT_ROLLED_BACK');}
    },
  });
}
