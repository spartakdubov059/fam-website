import { toYdbTimestamp } from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const fields=['id','sender_id','receiver_id','school_id','listing_id','body','is_read','created_at'];
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='MESSAGE_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.rows)||mapped.rows.length>10000)return fail('INVALID_MESSAGE_IMPORT_PLAN');
  const ids=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)
        ||(row.sender_id!==null&&(typeof row.sender_id!=='string'||!UUID.test(row.sender_id)))
        ||(row.receiver_id!==null&&(typeof row.receiver_id!=='string'||!UUID.test(row.receiver_id)))
        ||(row.sender_id===null&&row.receiver_id===null)
        ||(row.sender_id!==null&&row.sender_id===row.receiver_id)
        ||typeof row.school_id!=='string'||!row.school_id.trim()
        ||typeof row.listing_id!=='string'||(row.listing_id!==''&&!UUID.test(row.listing_id))
        ||typeof row.body!=='string'||row.body.trim().length<1||row.body.length>1000
        ||typeof row.is_read!=='boolean'||typeof row.created_at!=='string')return fail('INVALID_MESSAGE_IMPORT_ROW');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_MESSAGE_IMPORT_ROW');}
    if(ids.has(row.id))return fail('DUPLICATE_MESSAGE_IMPORT_ROW');
    ids.add(row.id);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
  return {ok:true,rows};
}

// Transactional writer for a reviewed offline mapper result. It reads no source
// data, supplies no reviewer authority, and can never authorize live migration.
export function createMessageYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid message query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length)return fail('EMPTY_MESSAGE_IMPORT');
    try{
      return await sql.begin(async tx=>{
        let inserted=0,unchanged=0;
        for(const row of plan.rows){
          for(const participant of [row.sender_id,row.receiver_id])if(participant!==null){
            const linked=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${participant} LIMIT 2;`);
            if(linked.length!==1||linked[0].school_id!==row.school_id)abort('MESSAGE_TARGET_PARTICIPANT_SCOPE_MISMATCH');
          }
          if(row.listing_id!==''){
            const listing=rows(await tx`SELECT user_id,school_id FROM fam_listings WHERE id = ${row.listing_id} LIMIT 2;`);
            if(listing.length!==1||listing[0].school_id!==row.school_id
                ||![row.sender_id,row.receiver_id].includes(listing[0].user_id))abort('MESSAGE_TARGET_LISTING_SCOPE_MISMATCH');
          }
          const timestamp=toYdbTimestamp(row.created_at);
          const existing=rows(await tx`SELECT id FROM fam_messages WHERE id = ${row.id} LIMIT 2;`);
          if(existing.length>1)abort('MESSAGE_TARGET_DUPLICATE');
          if(existing.length===1){
          const matches=rows(await tx`SELECT ((sender_id IS NULL AND ${row.sender_id===null})
                  OR sender_id = CAST(${row.sender_id??''} AS Utf8?)) AS exact_sender,
                ((receiver_id IS NULL AND ${row.receiver_id===null})
                  OR receiver_id = CAST(${row.receiver_id??''} AS Utf8?)) AS exact_receiver, school_id = ${row.school_id} AS exact_school,
                listing_id = ${row.listing_id} AS exact_listing, body = ${row.body} AS exact_body,
                is_read = ${row.is_read} AS exact_read,
                created_at = CAST(${timestamp} AS Timestamp) AS exact_timestamp
              FROM fam_messages WHERE id = ${row.id} LIMIT 2;`);
            if(matches.length!==1||Object.values(matches[0]).some(value=>value!==true))abort('MESSAGE_TARGET_CONFLICT');
            unchanged++;continue;
          }
          await tx`INSERT INTO fam_messages
            (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
            VALUES (${row.id},IF(${row.sender_id===null},CAST(NULL AS Utf8?),CAST(${row.sender_id??''} AS Utf8?)),
              IF(${row.receiver_id===null},CAST(NULL AS Utf8?),CAST(${row.receiver_id??''} AS Utf8?)),${row.school_id},${row.listing_id},${row.body},
              ${row.is_read},Unwrap(CAST(${timestamp} AS Timestamp)));`;
          const stored=rows(await tx`SELECT ((sender_id IS NULL AND ${row.sender_id===null})
                OR sender_id = CAST(${row.sender_id??''} AS Utf8?)) AS exact_sender,
              ((receiver_id IS NULL AND ${row.receiver_id===null})
                OR receiver_id = CAST(${row.receiver_id??''} AS Utf8?)) AS exact_receiver, school_id = ${row.school_id} AS exact_school,
              listing_id = ${row.listing_id} AS exact_listing, body = ${row.body} AS exact_body,
              is_read = ${row.is_read} AS exact_read,
              created_at = CAST(${timestamp} AS Timestamp) AS exact_timestamp
            FROM fam_messages WHERE id = ${row.id} LIMIT 2;`);
          if(stored.length!==1||Object.values(stored[0]).some(value=>value!==true))throw Error('message import postcondition failed');
          inserted++;
        }
        return {ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
      });
    }catch(error){return fail(importCodeOf(error)??'MESSAGE_IMPORT_ROLLED_BACK');}
  }});
}

export { prepare as validateMessageImportPlan };
