const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const validTimestamp=value=>{
  if(typeof value!=='string')return false;
  const match=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))return false;
  const date=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==match[1])return false;
  try{toYdbTimestamp(value);return true;}catch{return false;}
};
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};
export function toYdbTimestamp(value){
  const match=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match)throw new TypeError('invalid notification read timestamp');
  const epochMilliseconds=Date.parse(value);
  const totalMicroseconds=Number((match[1]??'').padEnd(6,'0')||'0');
  if(!Number.isFinite(epochMilliseconds)||epochMilliseconds<0||epochMilliseconds>=Date.UTC(2106,0,1))
    throw new TypeError('notification read timestamp outside YDB range');
  const epochMicroseconds=BigInt(epochMilliseconds)*1000n+BigInt(totalMicroseconds%1000);
  const milliseconds=Number(epochMicroseconds/1000n),subMillisecond=Number(epochMicroseconds%1000n);
  const iso=new Date(milliseconds).toISOString();
  return `${iso.slice(0,23)}${String(subMillisecond).padStart(3,'0')}Z`;
}

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='NOTIFICATION_READ_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.rows)||mapped.rows.length>10000)return fail('INVALID_NOTIFICATION_READ_IMPORT_PLAN');
  const keys=new Set();
  for(const row of mapped.rows){
    if(!exact(row,['user_id','notification_key','read_at'])||typeof row.user_id!=='string'||!UUID.test(row.user_id)
        ||typeof row.notification_key!=='string'||row.notification_key.length<1||row.notification_key.length>220
        ||!validTimestamp(row.read_at))return fail('INVALID_NOTIFICATION_READ_IMPORT_ROW');
    const key=JSON.stringify([row.user_id,row.notification_key]);
    if(keys.has(key))return fail('DUPLICATE_NOTIFICATION_READ_IMPORT_ROW');
    keys.add(key);
  }
  return {ok:true,rows:[...mapped.rows].sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.notification_key.localeCompare(b.notification_key))};
}

// Persist mapper output as read markers only. Existing markers are never
// overwritten; any timestamp conflict aborts the whole target transaction.
export function createNotificationReadYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid query result');return result[0];};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length)return fail('EMPTY_NOTIFICATION_READ_IMPORT');
    const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
    try{
      return await sql.begin(async tx=>{
        let inserted=0,unchanged=0;
        for(const row of plan.rows){
          const users=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
          if(users.length!==1)abort('NOTIFICATION_READ_TARGET_USER_MISSING_OR_AMBIGUOUS');
          const targetReadAt=toYdbTimestamp(row.read_at);
          const existing=rows(await tx`SELECT user_id FROM fam_notification_reads
            WHERE user_id = ${row.user_id} AND notification_key = ${row.notification_key} LIMIT 2;`);
          if(existing.length>1)abort('NOTIFICATION_READ_TARGET_DUPLICATE');
          if(existing.length===1){
            const exactTimestamp=rows(await tx`SELECT read_at = CAST(${targetReadAt} AS Timestamp) AS exact_timestamp
              FROM fam_notification_reads WHERE user_id = ${row.user_id} AND notification_key = ${row.notification_key} LIMIT 2;`);
            if(exactTimestamp.length!==1||exactTimestamp[0].exact_timestamp!==true)abort('NOTIFICATION_READ_TARGET_CONFLICT');
            unchanged++;continue;
          }
          await tx`INSERT INTO fam_notification_reads (user_id,notification_key,read_at)
            VALUES (${row.user_id},${row.notification_key},Unwrap(CAST(${targetReadAt} AS Timestamp)));`;
          const confirmed=rows(await tx`SELECT read_at = CAST(${targetReadAt} AS Timestamp) AS exact_timestamp
            FROM fam_notification_reads WHERE user_id = ${row.user_id} AND notification_key = ${row.notification_key} LIMIT 2;`);
          if(confirmed.length!==1||confirmed[0].exact_timestamp!==true)throw Error('notification read timestamp postcondition failed');
          inserted++;
        }
        return {ok:true,code:'NOTIFICATION_READ_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
      });
    }catch(error){return fail(importCodeOf(error)??'NOTIFICATION_READ_IMPORT_ROLLED_BACK');}
  }});
}

export { prepare as validateNotificationReadImportPlan };
