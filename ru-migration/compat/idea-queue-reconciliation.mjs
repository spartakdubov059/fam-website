import {createHash} from 'node:crypto';

const fields=['id','idea_id','user_id','school_id','image_path','status','attempts','next_attempt_at',
  'locked_until','last_reason_code','last_reason','created_at','updated_at'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const states=new Set(['queued','processing','retry','approved','rejected','manual_review','failed']);
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const time=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)
  &&Number.isFinite(Date.parse(value));
const timeKey=value=>value.slice(0,19)+'.'+(value.slice(19,-1).replace(/^\./,'')).padEnd(6,'0');
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
export function legacyIdeaQueueDigest(row){
  if(!exact(row,fields))throw new TypeError('invalid idea queue row');
  return hash(['fam-ru-idea-queue-row-v1',fields.map(key=>row[key])]);
}

// The idea media exporter already rebuilds images as pending local review.
// Reconcile every historical queue row against that plan without replaying
// leases, retry counters or historical moderation decisions.
export function reconcileLegacyIdeaQueue(rows,{ideas,mediaPlan,decisions}={}){
  if(!Array.isArray(rows)||rows.length>30000||!Array.isArray(ideas)||!Array.isArray(decisions)
    ||decisions.length!==rows.length||!mediaPlan?.ok||!Array.isArray(mediaPlan.idea_images)
    ||!Array.isArray(mediaPlan.image_integrity))return fail('INVALID_IDEA_QUEUE_INPUT');
  const ideaById=new Map(),reviewById=new Map(),seen=new Set(),refs=new Set(),receipts=[];
  const imageByRef=new Map(),integrityByRef=new Map();
  for(const image of mediaPlan.idea_images){
    const key=image.idea_id+':'+image.image_index;
    if(imageByRef.has(key))return fail('IDEA_QUEUE_MEDIA_RECONCILIATION_REQUIRED');
    imageByRef.set(key,image);
  }
  for(const image of mediaPlan.image_integrity){
    const key=image.idea_id+':'+image.image_index;
    if(integrityByRef.has(key))return fail('IDEA_QUEUE_MEDIA_RECONCILIATION_REQUIRED');
    integrityByRef.set(key,image);
  }
  for(const idea of ideas){
    if(!idea||!uuid.test(idea.id)||!uuid.test(idea.user_id)||typeof idea.school_id!=='string'
      ||!Array.isArray(idea.image_paths)||ideaById.has(idea.id))return fail('INVALID_IDEA_QUEUE_RELATION');
    ideaById.set(idea.id,idea);
  }
  for(const decision of decisions){
    if(!exact(decision,['queue_id','source_sha256','reviewed_by','reviewed_at','decision'])
      ||!uuid.test(decision.queue_id)||!uuid.test(decision.reviewed_by)||!time(decision.reviewed_at)
      ||!['requeue','archive_terminal'].includes(decision.decision)||reviewById.has(decision.queue_id))
      return fail('IDEA_QUEUE_REVIEW_REQUIRED');
    reviewById.set(decision.queue_id,decision);
  }
  for(const row of rows){
    if(!exact(row,fields)||!uuid.test(row.id)||!uuid.test(row.idea_id)||!uuid.test(row.user_id)
      ||typeof row.school_id!=='string'||!row.school_id.trim()||typeof row.image_path!=='string'
      ||row.image_path.length>256||!states.has(row.status)||!Number.isSafeInteger(row.attempts)||row.attempts<0
      ||!time(row.next_attempt_at)||(row.locked_until!==null&&!time(row.locked_until))
      ||!time(row.created_at)||!time(row.updated_at)||timeKey(row.updated_at)<timeKey(row.created_at)
      ||(row.last_reason_code!==null&&(typeof row.last_reason_code!=='string'||row.last_reason_code.length>80))
      ||(row.last_reason!==null&&(typeof row.last_reason!=='string'||row.last_reason.length>180))
      ||seen.has(row.id))return fail('INVALID_IDEA_QUEUE_ROW');
    seen.add(row.id);
    const idea=ideaById.get(row.idea_id),decision=reviewById.get(row.id);
    if(!idea||idea.user_id!==row.user_id||idea.school_id!==row.school_id
      ||idea.image_paths.filter(path=>path===row.image_path).length!==1)return fail('IDEA_QUEUE_RELATION_MISMATCH');
    const index=idea.image_paths.indexOf(row.image_path),ref=row.idea_id+':'+index;
    if(refs.has(ref))return fail('DUPLICATE_IDEA_QUEUE_IMAGE');
    refs.add(ref);
    if(!decision||decision.source_sha256!==legacyIdeaQueueDigest(row)
      ||timeKey(decision.reviewed_at)<timeKey(row.updated_at))return fail('IDEA_QUEUE_REVIEW_REQUIRED');
    const terminal=['approved','rejected','failed'].includes(row.status);
    if((decision.decision==='archive_terminal')!==terminal)return fail('IDEA_QUEUE_DECISION_MISMATCH');
    if(!terminal){
      const image=imageByRef.get(ref),integrity=integrityByRef.get(ref);
      if(!image||!integrity||image.user_id!==row.user_id||image.school_id!==row.school_id
        ||integrity.object_key!==image.object_key
        ||integrity.source_key_sha256!==createHash('sha256').update(row.image_path).digest('hex'))
        return fail('IDEA_QUEUE_MEDIA_RECONCILIATION_REQUIRED');
    }
    receipts.push(Object.freeze({source_id:row.id,source_sha256:decision.source_sha256,
      idea_id:row.idea_id,image_index:index,decision:decision.decision,
      reviewed_by:decision.reviewed_by,reviewed_at:decision.reviewed_at}));
  }
  return Object.freeze({ok:true,code:'IDEA_QUEUE_RECONCILED',receipts:Object.freeze(receipts.sort((a,b)=>a.source_id.localeCompare(b.source_id))),
    live_import_authorized:false});
}
