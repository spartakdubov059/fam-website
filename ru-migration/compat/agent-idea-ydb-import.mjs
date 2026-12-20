import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FIELDS=['id','school_id','report_date','agent_rule_key','title','summary','benefit','complexity','risk','evidence_kind','evidence_summary',
  'proposed_by','status','reviewed_by','reviewed_at','decision_note','created_at','source_updated_at'];
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const optionalText=value=>value===null||(typeof value==='string'&&!/[\u0000-\u001f\u007f]/.test(value));
const chars=value=>[...value].length;
const validTime=value=>{if(typeof value!=='string')return false;try{toYdbTimestamp(value);return Number.isFinite(Date.parse(value));}catch{return false;}};
const validDate=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(`${value}T00:00:00.000Z`);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;};
const errorCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','excluded','live_import_authorized'])||mapped.ok!==true||mapped.code!=='AGENT_IDEA_MAPPING_READY'
    ||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)||mapped.rows.length>10000||!Array.isArray(mapped.excluded)||mapped.excluded.length>10000)return fail('INVALID_AGENT_IDEA_IMPORT_PLAN');
  const ids=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,FIELDS)||!UUID.test(row.id)||row.id.toLowerCase()!==row.id
      ||(row.school_id!==null&&(!optionalText(row.school_id)||!row.school_id.trim()||row.school_id.length>128))
      ||(row.report_date!==null&&!validDate(row.report_date))
      ||(row.agent_rule_key!==null&&(typeof row.agent_rule_key!=='string'||!/^[-a-z0-9._:]{1,160}$/.test(row.agent_rule_key)))
      ||typeof row.title!=='string'||chars(row.title.trim())<3||chars(row.title)>120
      ||typeof row.summary!=='string'||chars(row.summary.trim())<10||chars(row.summary)>1200
      ||(row.benefit!==null&&(!optionalText(row.benefit)||chars(row.benefit)>600))
      ||!['small','medium','large'].includes(row.complexity)||!['low','medium','high'].includes(row.risk)
      ||!['observed','hypothesis'].includes(row.evidence_kind)
      ||(row.evidence_summary!==null&&(!optionalText(row.evidence_summary)||chars(row.evidence_summary)>1000))
      ||typeof row.proposed_by!=='string'||!/^[-A-Za-z0-9._:]{1,80}$/.test(row.proposed_by)
      ||!['pending','approved','rejected','queued','in_progress','completed'].includes(row.status)
      ||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))||(row.reviewed_at!==null&&!validTime(row.reviewed_at))
      ||(row.decision_note!==null&&(!optionalText(row.decision_note)||chars(row.decision_note)>500))||!validTime(row.created_at)
      ||(row.source_updated_at!==null&&(!validTime(row.source_updated_at)||toYdbTimestamp(row.source_updated_at)<toYdbTimestamp(row.created_at)))
      ||(row.status==='pending'&&(row.reviewed_by!==null||row.reviewed_at!==null||row.decision_note!==null))
      ||(['approved','rejected'].includes(row.status)&&(row.reviewed_by===null||row.reviewed_at===null)))return fail('INVALID_AGENT_IDEA_IMPORT_ROW');
    if(ids.has(row.id))return fail('DUPLICATE_AGENT_IDEA_IMPORT_ID');ids.add(row.id);
    rows.push(Object.freeze({...row}));
  }
  const excludedIds=new Set();
  for(const entry of mapped.excluded){
    if(!exact(entry,['source_id','reason_code'])||!UUID.test(entry.source_id)
      ||!['legacy_operational_state','privacy_review_exclusion','unmapped_source_scope'].includes(entry.reason_code)
      ||ids.has(entry.source_id)||excludedIds.has(entry.source_id))return fail('INVALID_AGENT_IDEA_EXCLUSION');
    excludedIds.add(entry.source_id);
  }
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  return {ok:true,rows,excludedCount:excludedIds.size};
}

// Transactional target-only importer. Historical status is preserved verbatim;
// old tasks are never resumed, and no new task is created from an idea.
export function createAgentIdeaYdbImporter(sql,{batchSize=250}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>500)throw new RangeError('invalid agent idea batch size');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid agent idea query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const importChunk=async chunk=>{
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of chunk){
        if(row.reviewed_by!==null){
          const reviewer=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${row.reviewed_by};`);
          if(!reviewer.length||(row.school_id!==null&&!reviewer.some(profile=>profile.school_id===row.school_id)))abort('AGENT_IDEA_TARGET_REVIEWER_MISSING_OR_OUT_OF_SCOPE');
        }
        const existing=rows(await tx`SELECT id FROM fam_agent_ideas WHERE id = ${row.id} LIMIT 2;`);
        if(existing.length>1)abort('AGENT_IDEA_TARGET_DUPLICATE');
        const created=toYdbTimestamp(row.created_at),reviewed=row.reviewed_at===null?null:toYdbTimestamp(row.reviewed_at);
        const updated=row.source_updated_at===null?null:toYdbTimestamp(row.source_updated_at);
        if(existing.length){
          const same=rows(await tx`SELECT
            ((school_id IS NULL AND ${row.school_id===null}) OR school_id = CAST(${row.school_id??''} AS Utf8?)) AS exact_school,
            ((report_date IS NULL AND ${row.report_date===null}) OR report_date = CAST(${row.report_date??''} AS Utf8?)) AS exact_report_date,
            ((agent_rule_key IS NULL AND ${row.agent_rule_key===null}) OR agent_rule_key = CAST(${row.agent_rule_key??''} AS Utf8?)) AS exact_rule,
            title = ${row.title} AS exact_title,summary = ${row.summary} AS exact_summary,
            ((benefit IS NULL AND ${row.benefit===null}) OR benefit = CAST(${row.benefit??''} AS Utf8?)) AS exact_benefit,
            complexity = ${row.complexity} AS exact_complexity,risk = ${row.risk} AS exact_risk,evidence_kind = ${row.evidence_kind} AS exact_evidence_kind,
            ((evidence_summary IS NULL AND ${row.evidence_summary===null}) OR evidence_summary = CAST(${row.evidence_summary??''} AS Utf8?)) AS exact_evidence_summary,
            proposed_by = ${row.proposed_by} AS exact_proposed_by,status = ${row.status} AS exact_status,
            ((reviewed_by IS NULL AND ${row.reviewed_by===null}) OR reviewed_by = CAST(${row.reviewed_by??''} AS Utf8?)) AS exact_reviewer,
            ((reviewed_at IS NULL AND ${reviewed===null}) OR reviewed_at = CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)) AS exact_reviewed,
            ((decision_note IS NULL AND ${row.decision_note===null}) OR decision_note = CAST(${row.decision_note??''} AS Utf8?)) AS exact_note,
            created_at = CAST(${created} AS Timestamp) AS exact_created,
            ((source_updated_at IS NULL AND ${updated===null}) OR source_updated_at = CAST(${updated??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)) AS exact_updated
            FROM fam_agent_ideas WHERE id = ${row.id} LIMIT 2;`);
          if(same.length!==1||Object.values(same[0]).some(value=>value!==true))abort('AGENT_IDEA_TARGET_CONFLICT');
          unchanged++;continue;
        }
        await tx`INSERT INTO fam_agent_ideas (id,school_id,report_date,agent_rule_key,title,summary,benefit,complexity,risk,evidence_kind,
          evidence_summary,proposed_by,status,reviewed_by,reviewed_at,decision_note,created_at,source_updated_at) VALUES (${row.id},
          IF(${row.school_id===null},CAST(NULL AS Utf8?),CAST(${row.school_id??''} AS Utf8?)),
          IF(${row.report_date===null},CAST(NULL AS Utf8?),CAST(${row.report_date??''} AS Utf8?)),
          IF(${row.agent_rule_key===null},CAST(NULL AS Utf8?),CAST(${row.agent_rule_key??''} AS Utf8?)),${row.title},${row.summary},
          IF(${row.benefit===null},CAST(NULL AS Utf8?),CAST(${row.benefit??''} AS Utf8?)),${row.complexity},${row.risk},${row.evidence_kind},
          IF(${row.evidence_summary===null},CAST(NULL AS Utf8?),CAST(${row.evidence_summary??''} AS Utf8?)),${row.proposed_by},${row.status},
          IF(${row.reviewed_by===null},CAST(NULL AS Utf8?),CAST(${row.reviewed_by??''} AS Utf8?)),
          IF(${reviewed===null},CAST(NULL AS Timestamp?),CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
          IF(${row.decision_note===null},CAST(NULL AS Utf8?),CAST(${row.decision_note??''} AS Utf8?)),Unwrap(CAST(${created} AS Timestamp)),
          IF(${updated===null},CAST(NULL AS Timestamp?),CAST(${updated??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)));`;
        const confirmed=rows(await tx`SELECT id FROM fam_agent_ideas WHERE id = ${row.id} LIMIT 2;`);
        if(confirmed.length!==1)throw Error('agent idea import postcondition failed');inserted++;
      }
      return {ok:true,inserted,unchanged};
    });}catch(error){return fail(errorCode(error)??'AGENT_IDEA_IMPORT_ROLLED_BACK');}
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    let inserted=0,unchanged=0;
    for(let offset=0;offset<plan.rows.length;offset+=batchSize){
      const result=await importChunk(plan.rows.slice(offset,offset+batchSize));
      if(!result.ok)return offset?{...result,inserted,unchanged,completed_rows:offset}:result;
      inserted+=result.inserted;unchanged+=result.unchanged;
    }
    return {ok:true,code:'AGENT_IDEA_BATCH_IMPORTED',inserted,unchanged,excluded:plan.excludedCount,live_import_authorized:false};
  }});
}
