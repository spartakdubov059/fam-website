const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACTIONS=new Set(['listing','idea','message']);
const MAX_SOURCE_COUNT=2_147_483_647;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};

function timestampParameter(value){
  if(typeof value!=='string')throw new TypeError('invalid quota timestamp');
  const match=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))throw new TypeError('invalid quota timestamp');
  const date=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==match[1])throw new TypeError('invalid quota date');
  const fraction=(match[2]??'').padEnd(6,'0');
  const subMillisecond=Number(fraction.slice(3));
  const milliseconds=Date.parse(value);
  if(milliseconds<0||milliseconds>=Date.UTC(2106,0,1))throw new TypeError('quota timestamp outside YDB range');
  const iso=new Date(milliseconds).toISOString();
  return `${iso.slice(0,23)}${String(subMillisecond).padStart(3,'0')}Z`;
}

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','expired_rows_omitted','live_import_authorized'])
      ||mapped.ok!==true||mapped.code!=='SUBMISSION_QUOTA_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.rows)||mapped.rows.length>10000
      ||!Number.isSafeInteger(mapped.expired_rows_omitted)||mapped.expired_rows_omitted<0||mapped.expired_rows_omitted>10000)
    return fail('INVALID_SUBMISSION_QUOTA_IMPORT_PLAN');
  const keys=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,['user_id','action','window_start','submission_count'])
        ||typeof row.user_id!=='string'||!UUID.test(row.user_id)||row.user_id.toLowerCase()!==row.user_id
        ||!ACTIONS.has(row.action)||typeof row.window_start!=='string'
        ||!Number.isSafeInteger(row.submission_count)||row.submission_count<0||row.submission_count>MAX_SOURCE_COUNT)
      return fail('INVALID_SUBMISSION_QUOTA_IMPORT_ROW');
    try{timestampParameter(row.window_start);}catch{return fail('INVALID_SUBMISSION_QUOTA_IMPORT_ROW');}
    const key=JSON.stringify([row.user_id,row.action]);
    if(keys.has(key))return fail('DUPLICATE_SUBMISSION_QUOTA_IMPORT_ROW');
    keys.add(key);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.action.localeCompare(b.action));
  return {ok:true,rows,expired_rows_omitted:mapped.expired_rows_omitted};
}

// Transactional target writer for an offline mapper result. It reads no source
// data and does not infer retention approval, operator authority, or cutover.
export function createSubmissionQuotaYdbImporter(sql,{batchSize=250}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>500)throw new RangeError('invalid quota batch size');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid quota query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const importChunk=async chunk=>{
    try{
      return await sql.begin(async tx=>{
        let inserted=0,unchanged=0;
        for(const row of chunk){
          const users=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
          if(users.length!==1)abort('SUBMISSION_QUOTA_TARGET_USER_MISSING_OR_AMBIGUOUS');
          const targetTime=timestampParameter(row.window_start);
          const existing=rows(await tx`SELECT window_start,submission_count FROM fam_submission_quotas
            WHERE user_id = ${row.user_id} AND action = ${row.action} ORDER BY window_start ASC;`);
          if(existing.length>1)abort('SUBMISSION_QUOTA_TARGET_MULTIPLE_WINDOWS');
          if(existing.length===1){
            const exactRow=rows(await tx`SELECT window_start = CAST(${targetTime} AS Timestamp) AS exact_window,
              submission_count = Unwrap(CAST(${row.submission_count} AS Uint32)) AS exact_count
              FROM fam_submission_quotas WHERE user_id = ${row.user_id} AND action = ${row.action}
                AND window_start = CAST(${targetTime} AS Timestamp) LIMIT 2;`);
            if(exactRow.length!==1||exactRow[0].exact_window!==true||exactRow[0].exact_count!==true)
              abort('SUBMISSION_QUOTA_TARGET_CONFLICT');
            unchanged++;continue;
          }
          await tx`INSERT INTO fam_submission_quotas (user_id,action,window_start,submission_count)
            VALUES (${row.user_id},${row.action},Unwrap(CAST(${targetTime} AS Timestamp)),Unwrap(CAST(${row.submission_count} AS Uint32)));`;
          const confirmed=rows(await tx`SELECT window_start = CAST(${targetTime} AS Timestamp) AS exact_window,
            submission_count = Unwrap(CAST(${row.submission_count} AS Uint32)) AS exact_count
            FROM fam_submission_quotas WHERE user_id = ${row.user_id} AND action = ${row.action}
              AND window_start = CAST(${targetTime} AS Timestamp) LIMIT 2;`);
          if(confirmed.length!==1||confirmed[0].exact_window!==true||confirmed[0].exact_count!==true)
            throw Error('submission quota import postcondition failed');
          inserted++;
        }
        return {ok:true,inserted,unchanged};
      });
    }catch(error){return fail(importCodeOf(error)??'SUBMISSION_QUOTA_IMPORT_ROLLED_BACK');}
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length){
      if(plan.expired_rows_omitted>0)return {ok:true,code:'SUBMISSION_QUOTA_NO_ACTIVE_ROWS',inserted:0,unchanged:0,
        expired_rows_omitted:plan.expired_rows_omitted,live_import_authorized:false};
      return fail('EMPTY_SUBMISSION_QUOTA_IMPORT');
    }
    let inserted=0,unchanged=0;
    for(let offset=0;offset<plan.rows.length;offset+=batchSize){
      const result=await importChunk(plan.rows.slice(offset,offset+batchSize));
      if(!result.ok)return offset?{...result,inserted,unchanged,completed_rows:offset}:result;
      inserted+=result.inserted;unchanged+=result.unchanged;
    }
    return {ok:true,code:'SUBMISSION_QUOTA_BATCH_IMPORTED',inserted,unchanged,
      expired_rows_omitted:plan.expired_rows_omitted,live_import_authorized:false};
  }});
}

export {timestampParameter as toYdbSubmissionQuotaTimestamp};
