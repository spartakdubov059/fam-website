import {prepareIdeaImageImportPlan} from './idea-image-ydb-import.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(key=>Object.hasOwn(row,key));
const fail=code=>({ok:false,code,live_import_authorized:false});

// Historical worker leases and decisions are never replayed. Each reviewed
// queue receipt must be accounted for by the same imported idea and image.
export function prepareLinkedIdeaQueue(plan,ideaPlan){
  if(plan?.code!=='IDEA_QUEUE_LINKED_PLAN'||!hex.test(plan.source_digest)
    ||!Array.isArray(plan.rows)||plan.rows.length>30000||!ideaPlan?.content?.ideas||!ideaPlan.media)
    return fail('INVALID_LINKED_IDEA_QUEUE');
  const media=prepareIdeaImageImportPlan(ideaPlan.media,30000);
  if(!media.ok)return fail('INVALID_LINKED_IDEA_MEDIA');
  const ideas=new Map(ideaPlan.content.ideas.map(idea=>[idea.id,idea]));
  const manifests=new Map(ideaPlan.content.image_manifest.map(row=>[row.idea_id,row]));
  const ids=new Set(),refs=new Set(),requeued=[],reviews=[];
  for(const row of plan.rows){
    if(!exact(row,['source_id','source_sha256','idea_id','image_index','decision','reviewed_by','reviewed_at'])
      ||!uuid.test(row.source_id)||!hex.test(row.source_sha256)||!uuid.test(row.idea_id)
      ||!uuid.test(row.reviewed_by)||typeof row.reviewed_at!=='string'
      ||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(row.reviewed_at)
      ||!Number.isFinite(Date.parse(row.reviewed_at))
      ||!Number.isInteger(row.image_index)||row.image_index<0||row.image_index>2
      ||!['requeue','archive_terminal'].includes(row.decision)||ids.has(row.source_id)
      ||refs.has(row.idea_id+':'+row.image_index)||!ideas.has(row.idea_id))
      return fail('INVALID_LINKED_IDEA_QUEUE_RECEIPT');
    const idea=ideas.get(row.idea_id);
    if(row.reviewed_by===idea.user_id)return fail('LINKED_IDEA_QUEUE_SELF_REVIEW');
    const manifest=manifests.get(row.idea_id);
    if(!manifest||manifest.user_id!==idea.user_id||manifest.school_id!==idea.school_id
      ||!hex.test(manifest.source_key_sha256s?.[row.image_index]??''))
      return fail('LINKED_IDEA_QUEUE_SOURCE_MISSING');
    ids.add(row.source_id);refs.add(row.idea_id+':'+row.image_index);
    reviews.push({reviewed_by:row.reviewed_by,school_id:idea.school_id});
    if(row.decision==='requeue'){
      const image=media.imagesByIdea.get(row.idea_id)?.find(item=>item.image_index===row.image_index);
      if(!image||image.user_id!==idea.user_id||image.school_id!==idea.school_id)
        return fail('LINKED_IDEA_QUEUE_MEDIA_MISSING');
      requeued.push(image);
    }
  }
  return {ok:true,requeued,reviews,count:plan.rows.length};
}

export function createLinkedIdeaQueueVerifier(sql,ideaPlan){
  return {async importBatch(plan){
    const prepared=prepareLinkedIdeaQueue(plan,ideaPlan);
    if(!prepared.ok)return prepared;
    try{
      for(const review of prepared.reviews){
        const [reviewers]=await sql`SELECT school_id,role,active FROM fam_user_profiles
          WHERE user_id=${review.reviewed_by} LIMIT 2;`;
        if(reviewers.length!==1||reviewers[0].school_id!==review.school_id||reviewers[0].active!==true
          ||!['school_admin','council_member'].includes(reviewers[0].role))return fail('LINKED_IDEA_QUEUE_REVIEWER_UNAUTHORIZED');
        const [suspensions]=await sql`SELECT suspension_id FROM fam_account_suspensions
          WHERE target_id=${review.reviewed_by} AND school_id=${review.school_id}
          AND status='active' AND expires_at > CurrentUtcTimestamp() LIMIT 1;`;
        if(suspensions.length)return fail('LINKED_IDEA_QUEUE_REVIEWER_SUSPENDED');
      }
      for(const image of prepared.requeued){
        const [links]=await sql`SELECT idea_id,image_index,object_key,user_id,school_id FROM fam_idea_images
          WHERE idea_id=${image.idea_id} LIMIT 4;`;
        const matches=links.filter(row=>Number(row.image_index)===image.image_index);
        if(matches.length!==1||matches[0].object_key!==image.object_key||matches[0].user_id!==image.user_id
          ||matches[0].school_id!==image.school_id)return fail('LINKED_IDEA_QUEUE_TARGET_MISMATCH');
        const [ideas]=await sql`SELECT image_status,ai_status FROM fam_ideas WHERE id=${image.idea_id} LIMIT 2;`;
        if(ideas.length!==1||ideas[0].image_status!=='pending'||!['pending','rejected'].includes(ideas[0].ai_status))
          return fail('LINKED_IDEA_QUEUE_NOT_PENDING');
      }
      return {ok:true,inserted:0,unchanged:prepared.count};
    }catch{return fail('LINKED_IDEA_QUEUE_VERIFY_FAILED');}
  }};
}
