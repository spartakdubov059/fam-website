// Offline source mapper. It reads no source, performs no writes and never
// treats mapped legacy rows as authorization to expose them in the RU UI.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));

function validTimestamp(value){
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))return false;
  const date=new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===match[1];
}

export function mapLegacyFeedback(sourceRows,{profiles,listings}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles)||!Array.isArray(listings))
    return fail('INVALID_FEEDBACK_INPUT');
  const users=new Set();
  for(const row of profiles){
    if(!exact(row,['user_id'])||typeof row.user_id!=='string'||!UUID.test(row.user_id)||users.has(row.user_id))
      return fail('INVALID_FEEDBACK_PROFILES');
    users.add(row.user_id);
  }
  const eventIds=new Set();
  for(const row of listings){
    if(!exact(row,['id'])||typeof row.id!=='string'||!UUID.test(row.id)||eventIds.has(row.id))
      return fail('INVALID_FEEDBACK_LISTINGS');
    eventIds.add(row.id);
  }
  const ids=new Set(),rows=[];
  for(let index=0;index<sourceRows.length;index++){
    const source=sourceRows[index];
    if(!exact(source,['id','event_id','user_id','stars','text','created_at'])
      ||typeof source.id!=='string'||!UUID.test(source.id)
      ||typeof source.event_id!=='string'||!UUID.test(source.event_id)
      ||typeof source.user_id!=='string'||!UUID.test(source.user_id)
      ||!Number.isSafeInteger(source.stars)||source.stars<0||source.stars>2147483647
      ||(source.text!==null&&typeof source.text!=='string')
      ||(source.created_at!==null&&!validTimestamp(source.created_at)))
      return {...fail('INVALID_FEEDBACK_ROW'),row_index:index};
    if(ids.has(source.id))return {...fail('DUPLICATE_FEEDBACK_ID'),row_index:index};
    if(!users.has(source.user_id))return {...fail('UNKNOWN_FEEDBACK_USER'),row_index:index};
    if(!eventIds.has(source.event_id))return {...fail('UNKNOWN_FEEDBACK_LISTING'),row_index:index};
    ids.add(source.id);
    rows.push(Object.freeze({...source}));
  }
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  return Object.freeze({ok:true,code:'FEEDBACK_MAPPING_READY',rows:Object.freeze(rows),live_import_authorized:false});
}

export {validTimestamp as isValidFeedbackTimestamp};
