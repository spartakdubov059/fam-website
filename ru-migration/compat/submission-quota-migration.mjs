const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const QUOTAS=Object.freeze({listing:{limit:5,window_ms:3_600_000},idea:{limit:5,window_ms:3_600_000},message:{limit:8,window_ms:60_000}});
const MAX_SOURCE_COUNT=2_147_483_647;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function parseTimestampMicros(value){
 if(typeof value!=='string')return null;
 const match=TIMESTAMP.exec(value);
 if(!match)return null;
 const day=new Date(`${match[1]}T00:00:00.000Z`),millis=Date.parse(value);
 if(!Number.isFinite(millis)||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==match[1])return null;
 const fractionMicros=Number((match[2]??'').padEnd(6,'0'));
 // Date.parse validates the offset and calendar but retains only milliseconds.
 // Add the remaining microseconds so expiry decisions match PostgreSQL exactly.
 return BigInt(millis)*1000n+BigInt(fractionMicros%1000);
}

// Reconcile only the live source windows; expired throttles have no remaining
// enforcement effect and are intentionally not carried into the target.
export function mapLegacySubmissionQuotas(sourceRows,{now=Date.now(),messageLimitRows=[]}={}){
 if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(messageLimitRows)
    ||messageLimitRows.length>10000||sourceRows.length+messageLimitRows.length>10000)
  return fail('INVALID_SUBMISSION_QUOTA_ROWS');
 const nowMicros=Number.isSafeInteger(now)?BigInt(now)*1000n:parseTimestampMicros(now);
 if(nowMicros===null)return fail('INVALID_SUBMISSION_QUOTA_ROWS');
 const seen=new Set(),rows=[],messagesByUser=new Map();let expired=0;
 for(let index=0;index<sourceRows.length;index++){
  const row=sourceRows[index];
  if(!exact(row,['user_id','kind','window_started_at','submission_count'])||typeof row.user_id!=='string'
    ||!UUID.test(row.user_id)||row.user_id.toLowerCase()!==row.user_id||!Object.hasOwn(QUOTAS,row.kind)
    ||!Number.isSafeInteger(row.submission_count)||row.submission_count<0||row.submission_count>MAX_SOURCE_COUNT){
   return {...fail('INVALID_SUBMISSION_QUOTA_ROW'),row_index:index};
  }
  const startedAt=parseTimestampMicros(row.window_started_at);
  if(startedAt===null||startedAt>nowMicros)return {...fail('INVALID_SUBMISSION_QUOTA_ROW'),row_index:index};
  const key=JSON.stringify([row.user_id,row.kind]);
  if(seen.has(key))return {...fail('DUPLICATE_SUBMISSION_QUOTA'),row_index:index};
  seen.add(key);
  if(startedAt+BigInt(QUOTAS[row.kind].window_ms)*1000n<=nowMicros){expired++;continue;}
  if(row.kind==='message'){
   messagesByUser.set(row.user_id,{user_id:row.user_id,action:'message',window_start:row.window_started_at,
    submission_count:row.submission_count,startedAt});
   continue;
  }
  rows.push(Object.freeze({user_id:row.user_id,action:row.kind,window_start:row.window_started_at,
   submission_count:row.submission_count}));
 }
 const messageLimitUsers=new Set();
 for(let index=0;index<messageLimitRows.length;index++){
  const row=messageLimitRows[index];
  if(!exact(row,['user_id','last_sent_at','count_last_minute'])||typeof row.user_id!=='string'
    ||!UUID.test(row.user_id)||row.user_id.toLowerCase()!==row.user_id
    ||!Number.isSafeInteger(row.count_last_minute)||row.count_last_minute<0||row.count_last_minute>MAX_SOURCE_COUNT){
   return {...fail('INVALID_MESSAGE_LIMIT_ROW'),row_index:index};
  }
  const lastSentAt=parseTimestampMicros(row.last_sent_at);
  if(lastSentAt===null||lastSentAt>nowMicros)return {...fail('INVALID_MESSAGE_LIMIT_ROW'),row_index:index};
  if(messageLimitUsers.has(row.user_id))return {...fail('DUPLICATE_MESSAGE_LIMIT'),row_index:index};
  messageLimitUsers.add(row.user_id);
  if(lastSentAt+BigInt(QUOTAS.message.window_ms)*1000n<=nowMicros){expired++;continue;}
  const contentQuota=messagesByUser.get(row.user_id);
  if(!contentQuota){
   messagesByUser.set(row.user_id,{user_id:row.user_id,action:'message',window_start:row.last_sent_at,
    submission_count:row.count_last_minute,startedAt:lastSentAt});
   continue;
  }
  const useLatestTimestamp=lastSentAt>contentQuota.startedAt;
  contentQuota.window_start=useLatestTimestamp?row.last_sent_at:contentQuota.window_start;
  contentQuota.startedAt=useLatestTimestamp?lastSentAt:contentQuota.startedAt;
  contentQuota.submission_count=Math.max(contentQuota.submission_count,row.count_last_minute);
 }
 for(const row of messagesByUser.values()){
  rows.push(Object.freeze({user_id:row.user_id,action:row.action,window_start:row.window_start,
   submission_count:row.submission_count}));
 }
 rows.sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.action.localeCompare(b.action));
 return Object.freeze({ok:true,code:'SUBMISSION_QUOTA_MAPPING_READY',rows:Object.freeze(rows),
  expired_rows_omitted:expired,live_import_authorized:false});
}
