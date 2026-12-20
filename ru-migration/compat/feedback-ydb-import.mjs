import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const fields=['id','event_id','user_id','stars','text','created_at'];
const errorCode=error=>{
  const seen=new Set();let current=error;
  for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='FEEDBACK_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.rows)||mapped.rows.length>10000)return fail('INVALID_FEEDBACK_IMPORT_PLAN');
  const ids=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)
      ||typeof row.event_id!=='string'||!UUID.test(row.event_id)
      ||typeof row.user_id!=='string'||!UUID.test(row.user_id)
      ||!Number.isSafeInteger(row.stars)||row.stars<0||row.stars>2147483647
      ||(row.text!==null&&typeof row.text!=='string')
      ||(row.created_at!==null&&typeof row.created_at!=='string'))return fail('INVALID_FEEDBACK_IMPORT_ROW');
    if(row.created_at!==null){try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_FEEDBACK_IMPORT_ROW');}}
    if(ids.has(row.id))return fail('DUPLICATE_FEEDBACK_IMPORT_ID');
    ids.add(row.id);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  return {ok:true,rows};
}

// Transactional writer for reviewed offline mapper results. It does not expose
// feedback publicly and cannot authorize reading from the source or cutover.
export function createFeedbackYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid feedback query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const isExact=async(tx,row,createdAt)=>{
    let matches;
    if(row.text===null&&createdAt===null){
      matches=rows(await tx`SELECT event_id = ${row.event_id} AS exact_event,user_id = ${row.user_id} AS exact_user,
        stars = ${row.stars} AS exact_stars,text IS NULL AS exact_text,created_at IS NULL AS exact_created
        FROM fam_feedbacks WHERE id = ${row.id} LIMIT 2;`);
    }else if(row.text===null){
      matches=rows(await tx`SELECT event_id = ${row.event_id} AS exact_event,user_id = ${row.user_id} AS exact_user,
        stars = ${row.stars} AS exact_stars,text IS NULL AS exact_text,created_at = CAST(${createdAt} AS Timestamp) AS exact_created
        FROM fam_feedbacks WHERE id = ${row.id} LIMIT 2;`);
    }else if(createdAt===null){
      matches=rows(await tx`SELECT event_id = ${row.event_id} AS exact_event,user_id = ${row.user_id} AS exact_user,
        stars = ${row.stars} AS exact_stars,text = ${row.text} AS exact_text,created_at IS NULL AS exact_created
        FROM fam_feedbacks WHERE id = ${row.id} LIMIT 2;`);
    }else{
      matches=rows(await tx`SELECT event_id = ${row.event_id} AS exact_event,user_id = ${row.user_id} AS exact_user,
        stars = ${row.stars} AS exact_stars,text = ${row.text} AS exact_text,
        created_at = CAST(${createdAt} AS Timestamp) AS exact_created FROM fam_feedbacks WHERE id = ${row.id} LIMIT 2;`);
    }
    return matches.length===1&&Object.values(matches[0]).every(value=>value===true);
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length)return fail('EMPTY_FEEDBACK_IMPORT');
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of plan.rows){
        const user=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
        if(user.length!==1)abort('FEEDBACK_TARGET_USER_MISSING_OR_AMBIGUOUS');
        const listing=rows(await tx`SELECT id FROM fam_listings WHERE id = ${row.event_id} LIMIT 2;`);
        if(listing.length!==1)abort('FEEDBACK_TARGET_LISTING_MISSING_OR_AMBIGUOUS');
        const existing=rows(await tx`SELECT id FROM fam_feedbacks WHERE id = ${row.id} LIMIT 2;`);
        if(existing.length>1)abort('FEEDBACK_TARGET_DUPLICATE');
        const createdAt=row.created_at===null?null:toYdbTimestamp(row.created_at);
        if(existing.length===1){
          if(!await isExact(tx,row,createdAt))abort('FEEDBACK_TARGET_CONFLICT');
          unchanged++;continue;
        }
        if(row.text===null&&createdAt===null){
          await tx`INSERT INTO fam_feedbacks (id,event_id,user_id,stars,text,created_at)
            VALUES (${row.id},${row.event_id},${row.user_id},${row.stars},CAST(NULL AS Utf8?),CAST(NULL AS Timestamp?));`;
        }else if(row.text===null){
          await tx`INSERT INTO fam_feedbacks (id,event_id,user_id,stars,text,created_at)
            VALUES (${row.id},${row.event_id},${row.user_id},${row.stars},CAST(NULL AS Utf8?),Unwrap(CAST(${createdAt} AS Timestamp)));`;
        }else if(createdAt===null){
          await tx`INSERT INTO fam_feedbacks (id,event_id,user_id,stars,text,created_at)
            VALUES (${row.id},${row.event_id},${row.user_id},${row.stars},${row.text},CAST(NULL AS Timestamp?));`;
        }else{
          await tx`INSERT INTO fam_feedbacks (id,event_id,user_id,stars,text,created_at)
            VALUES (${row.id},${row.event_id},${row.user_id},${row.stars},${row.text},Unwrap(CAST(${createdAt} AS Timestamp)));`;
        }
        if(!await isExact(tx,row,createdAt))throw Error('feedback import postcondition failed');
        inserted++;
      }
      return {ok:true,code:'FEEDBACK_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
    });}catch(error){return fail(errorCode(error)??'FEEDBACK_IMPORT_ROLLED_BACK');}
  }});
}

export { prepare as validateFeedbackImportPlan };
