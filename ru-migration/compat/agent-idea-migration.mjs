import {createHash} from 'node:crypto';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const FIELDS=Object.freeze(['id','title','summary','benefit','complexity','risk','evidence_kind','evidence_summary','status','proposed_by',
  'reviewed_by','reviewed_at','decision_note','created_at','updated_at','school_id','report_date','agent_rule_key']);
const REVIEW_FIELDS=Object.freeze(['source_id','source_sha256','decision','reason_code']);
const EXCLUDE_REASONS=new Set(['legacy_operational_state','privacy_review_exclusion','unmapped_source_scope']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const length=value=>[...value].length;
const validTime=value=>{
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);if(!match||!Number.isFinite(Date.parse(value)))return false;
  const day=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==match[1])return false;
  try{toYdbTimestamp(value);return true;}catch{return false;}
};
const validDate=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(`${value}T00:00:00.000Z`);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
};

export function legacyAgentIdeaReviewDigest(row){
  if(!exact(row,FIELDS))throw new TypeError('invalid legacy agent idea row');
  return createHash('sha256').update(JSON.stringify(FIELDS.map(field=>[field,row[field]]))).digest('hex');
}

// Offline mapper for explicitly reviewed legacy ideas. It reads no source DB,
// never creates a task, and cannot authorize a live import.
export function mapLegacyAgentIdeas(sourceRows,{profiles,schools,reviewManifest}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles)||!Array.isArray(schools)
      ||!Array.isArray(reviewManifest)||reviewManifest.length>10000)return fail('INVALID_AGENT_IDEA_INPUT');
  const profileSchool=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)||typeof profile.school_id!=='string'
      ||!profile.school_id.trim()||profile.school_id.length>128||profileSchool.has(profile.user_id))return fail('INVALID_AGENT_IDEA_PROFILES');
    profileSchool.set(profile.user_id,profile.school_id);
  }
  const schoolSet=new Set();
  for(const school of schools){
    if(!exact(school,['school_id'])||typeof school.school_id!=='string'||!school.school_id.trim()
      ||school.school_id.length>128||schoolSet.has(school.school_id))return fail('INVALID_AGENT_IDEA_SCHOOLS');
    schoolSet.add(school.school_id);
  }
  const reviews=new Map();
  for(const review of reviewManifest){
    if(!exact(review,REVIEW_FIELDS)||!UUID.test(review.source_id)||typeof review.source_sha256!=='string'
      ||!/^[a-f0-9]{64}$/.test(review.source_sha256)||!['retain','exclude'].includes(review.decision)
      ||(review.decision==='retain'&&review.reason_code!==null)
      ||(review.decision==='exclude'&&!EXCLUDE_REASONS.has(review.reason_code))||reviews.has(review.source_id))return fail('INVALID_AGENT_IDEA_REVIEW_MANIFEST');
    reviews.set(review.source_id,review);
  }
  const ids=new Set(),rows=[],excluded=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,FIELDS)||!UUID.test(row.id)||row.id.toLowerCase()!==row.id||typeof row.title!=='string'||length(row.title.trim())<3||length(row.title)>120
      ||typeof row.summary!=='string'||length(row.summary.trim())<10||length(row.summary)>1200
      ||(row.benefit!==null&&(typeof row.benefit!=='string'||length(row.benefit)>600))
      ||!['small','medium','large'].includes(row.complexity)||!['low','medium','high'].includes(row.risk)
      ||!['observed','hypothesis'].includes(row.evidence_kind)
      ||(row.evidence_summary!==null&&(typeof row.evidence_summary!=='string'||length(row.evidence_summary)>1000))
      ||!['pending','approved','rejected','queued','in_progress','completed'].includes(row.status)
      ||typeof row.proposed_by!=='string'||!/^[-A-Za-z0-9._:]{1,80}$/.test(row.proposed_by)
      ||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))||(row.reviewed_at!==null&&!validTime(row.reviewed_at))
      ||(row.decision_note!==null&&(typeof row.decision_note!=='string'||length(row.decision_note)>500))
      ||!validTime(row.created_at)||!validTime(row.updated_at)||toYdbTimestamp(row.updated_at)<toYdbTimestamp(row.created_at)
      ||(row.school_id!==null&&(typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128))
      ||(row.report_date!==null&&!validDate(row.report_date))
      ||(row.agent_rule_key!==null&&(typeof row.agent_rule_key!=='string'||!/^[-a-z0-9._:]{1,160}$/.test(row.agent_rule_key))))
      return {...fail('INVALID_AGENT_IDEA_ROW'),row_index:index};
    if(ids.has(row.id))return {...fail('DUPLICATE_AGENT_IDEA_ID'),row_index:index};ids.add(row.id);
    const review=reviews.get(row.id);
    if(!review)return {...fail('AGENT_IDEA_REVIEW_REQUIRED'),row_index:index};
    if(review.source_sha256!==legacyAgentIdeaReviewDigest(row))return {...fail('AGENT_IDEA_REVIEW_CONTENT_MISMATCH'),row_index:index};
    if(review.decision==='exclude'){
      excluded.push(Object.freeze({source_id:row.id,reason_code:review.reason_code}));continue;
    }
    if(row.status==='pending'&&(row.reviewed_by!==null||row.reviewed_at!==null||row.decision_note!==null))
      return {...fail('INVALID_PENDING_AGENT_IDEA_REVIEW_STATE'),row_index:index};
    if(['approved','rejected'].includes(row.status)&&(row.reviewed_by===null||row.reviewed_at===null))
      return {...fail('INCOMPLETE_AGENT_IDEA_REVIEW_STATE'),row_index:index};
    if(row.school_id!==null&&!schoolSet.has(row.school_id))return {...fail('UNKNOWN_AGENT_IDEA_SCHOOL'),row_index:index};
    if(row.reviewed_by!==null){
      const reviewerSchool=profileSchool.get(row.reviewed_by);
      if(!reviewerSchool||(row.school_id!==null&&reviewerSchool!==row.school_id))return {...fail('AGENT_IDEA_REVIEWER_SCOPE_MISMATCH'),row_index:index};
    }
    rows.push(Object.freeze({id:row.id,school_id:row.school_id,report_date:row.report_date,agent_rule_key:row.agent_rule_key,
      title:row.title,summary:row.summary,benefit:row.benefit,complexity:row.complexity,risk:row.risk,evidence_kind:row.evidence_kind,
      evidence_summary:row.evidence_summary,proposed_by:row.proposed_by,status:row.status,reviewed_by:row.reviewed_by,
      reviewed_at:row.reviewed_at,decision_note:row.decision_note,created_at:row.created_at,source_updated_at:row.updated_at}));
  }
  if(reviews.size!==sourceRows.length)return fail('INVALID_AGENT_IDEA_REVIEW_MANIFEST');
  rows.sort((a,b)=>a.id.localeCompare(b.id));excluded.sort((a,b)=>a.source_id.localeCompare(b.source_id));
  return Object.freeze({ok:true,code:'AGENT_IDEA_MAPPING_READY',rows:Object.freeze(rows),excluded:Object.freeze(excluded),live_import_authorized:false});
}
