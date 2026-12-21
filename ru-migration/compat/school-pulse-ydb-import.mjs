const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

export function toYdbSchoolPulseTimestamp(value){
  const match=typeof value==='string'&&/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match)throw new TypeError('invalid school pulse timestamp');
  const milliseconds=Date.parse(value),date=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(milliseconds)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==match[1]
      ||milliseconds<0||milliseconds>=Date.UTC(2106,0,1))throw new TypeError('school pulse timestamp outside YDB range');
  const fraction=(match[2]??'').padEnd(6,'0');
  const subMillisecond=Number(fraction.slice(3));
  return `${new Date(milliseconds).toISOString().slice(0,23)}${String(subMillisecond).padStart(3,'0')}Z`;
}

function timestampMicros(value){
  try{
    toYdbSchoolPulseTimestamp(value);
    const match=/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
    const millisecond=Date.parse(value);
    if(!Number.isFinite(millisecond))return null;
    return BigInt(millisecond)*1000n+BigInt((match?.[1]??'').padEnd(6,'0').slice(3)||'0');
  }catch{return null;}
}

const boundedText=(value,min,max)=>typeof value==='string'&&value.trim().length>0
  &&![...value].some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127)
  &&[...value.trim()].length>=min&&[...value].length<=max;

function prepare(mapped,schoolIds,now){
  if(!(schoolIds instanceof Set)||[...schoolIds].some(id=>typeof id!=='string'||!id.trim())
      ||!exact(mapped,['ok','code','announcements','polls','votes','live_import_authorized'])
      ||mapped.ok!==true||mapped.code!=='SCHOOL_PULSE_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.announcements)||mapped.announcements.length>10000
      ||!Array.isArray(mapped.polls)||mapped.polls.length>10000
      ||!Array.isArray(mapped.votes)||mapped.votes.length>10000)return fail('INVALID_SCHOOL_PULSE_IMPORT_PLAN');
  if(!Number.isSafeInteger(now)||now<0)return fail('INVALID_SCHOOL_PULSE_IMPORT_CLOCK');
  const nowMicros=BigInt(now)*1000n,dayMicros=86400n*1000000n;
  const announcements=[],polls=[],votes=[],announcementIds=new Set(),pollById=new Map(),voteKeys=new Set();
  const timestamp=value=>{try{return toYdbSchoolPulseTimestamp(value);}catch{return null;}};
  for(const row of mapped.announcements){
    const published=timestampMicros(row?.published_at),expires=timestampMicros(row?.expires_at);
    if(!exact(row,['announcement_id','school_id','author_id','title','body','kind','event_starts_at','published_at','expires_at','created_at'])
        ||typeof row.announcement_id!=='string'||!UUID.test(row.announcement_id)||typeof row.school_id!=='string'||!schoolIds.has(row.school_id)
        ||row.author_id!==null&&(typeof row.author_id!=='string'||!UUID.test(row.author_id))
        ||!boundedText(row.title,4,90)||!boundedText(row.body,4,450)||!['news','important','open_event'].includes(row.kind)
        ||row.event_starts_at!==null&&timestamp(row.event_starts_at)===null
        ||timestamp(row.published_at)===null||timestamp(row.expires_at)===null||timestamp(row.created_at)===null
        ||expires<=published||expires>published+93n*24n*60n*60n*1000000n
        ||row.kind==='open_event'&&(row.event_starts_at===null||timestampMicros(row.event_starts_at)<published
          ||timestampMicros(row.event_starts_at)>published+90n*24n*60n*60n*1000000n
          ||expires<=timestampMicros(row.event_starts_at))
        ||row.kind!=='open_event'&&row.event_starts_at!==null
        ||announcementIds.has(row.announcement_id))return fail('INVALID_SCHOOL_PULSE_IMPORT_ROW');
    // YDB asynchronously deletes rows after expires_at + P1D. Never silently lose history.
    if(expires+dayMicros<=nowMicros)return fail('SCHOOL_PULSE_RETENTION_REVIEW_REQUIRED');
    announcementIds.add(row.announcement_id);announcements.push(Object.freeze({...row}));
  }
  for(const row of mapped.polls){
    const created=timestampMicros(row?.created_at),closes=timestampMicros(row?.closes_at);
    if(!exact(row,['poll_id','school_id','author_id','question','options_json','closes_at','created_at'])
        ||typeof row.poll_id!=='string'||!UUID.test(row.poll_id)||typeof row.school_id!=='string'||!schoolIds.has(row.school_id)
        ||row.author_id!==null&&(typeof row.author_id!=='string'||!UUID.test(row.author_id))
        ||!boundedText(row.question,8,140)||typeof row.options_json!=='string'||timestamp(row.closes_at)===null
        ||timestamp(row.created_at)===null||pollById.has(row.poll_id))return fail('INVALID_SCHOOL_PULSE_IMPORT_ROW');
    let options;try{options=JSON.parse(row.options_json);}catch{return fail('INVALID_SCHOOL_PULSE_IMPORT_ROW');}
    if(!Array.isArray(options)||options.length<2||options.length>8||!options.every(value=>boundedText(value,2,70))
        ||new Set(options.map(value=>value.trim().toLocaleLowerCase('ru-RU'))).size!==options.length
        ||closes<=created||closes>created+14n*24n*60n*60n*1000000n)return fail('INVALID_SCHOOL_PULSE_IMPORT_ROW');
    const frozen=Object.freeze({...row});pollById.set(row.poll_id,{row:frozen,created,closes,options});polls.push(frozen);
  }
  for(const row of mapped.votes){
    if(!exact(row,['poll_id','voter_id','school_id','choice_index','created_at'])
        ||typeof row.poll_id!=='string'||!UUID.test(row.poll_id)||typeof row.voter_id!=='string'||!UUID.test(row.voter_id)
        ||typeof row.school_id!=='string'||!schoolIds.has(row.school_id)||!Number.isInteger(row.choice_index)
        ||row.choice_index<0||row.choice_index>7||timestamp(row.created_at)===null)return fail('INVALID_SCHOOL_PULSE_IMPORT_ROW');
    const poll=pollById.get(row.poll_id),created=timestampMicros(row.created_at);
    if(!poll||poll.row.school_id!==row.school_id||row.choice_index>=poll.options.length
        ||created<poll.created||created>=poll.closes)return fail('SCHOOL_PULSE_IMPORT_LINK_MISMATCH');
    // Votes have a P180D TTL in the target schema.
    if(created+180n*dayMicros<=nowMicros)return fail('SCHOOL_PULSE_RETENTION_REVIEW_REQUIRED');
    const key=JSON.stringify([row.poll_id,row.voter_id]);
    if(voteKeys.has(key))return fail('DUPLICATE_SCHOOL_PULSE_IMPORT_VOTE');
    voteKeys.add(key);votes.push(Object.freeze({...row}));
  }
  if(announcements.length+polls.length+votes.length===0)return fail('EMPTY_SCHOOL_PULSE_IMPORT');
  const by=(field)=>(a,b)=>a[field].localeCompare(b[field]);
  announcements.sort(by('announcement_id'));polls.sort(by('poll_id'));
  votes.sort((a,b)=>a.poll_id.localeCompare(b.poll_id)||a.voter_id.localeCompare(b.voter_id));
  return {ok:true,announcements,polls,votes};
}

// Transactional target writer for a reviewed offline mapper result only.
// This module has no source connection and cannot authorize live import or cutover.
export function createSchoolPulseYdbImporter(sql,{schoolIds,onError,now=Date.now,batchSize=250}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>250)throw new TypeError('invalid school pulse batch size');
  const allowedSchools=schoolIds instanceof Set?new Set(schoolIds):null;
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid school pulse query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  async function importChunk(mapped,clock,{requireExistingPolls=false}={}){
    const plan=prepare(mapped,allowedSchools,clock);if(!plan.ok)return plan;
    try{
      return await sql.begin(async tx=>{
        let insertedAnnouncements=0,unchangedAnnouncements=0,insertedPolls=0,unchangedPolls=0,insertedVotes=0,unchangedVotes=0;
        const checkProfile=async(userId,schoolId)=>{
          const found=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${userId} LIMIT 2;`);
          if(found.length!==1||found[0].school_id!==schoolId)abort('SCHOOL_PULSE_IMPORT_PROFILE_SCOPE_MISMATCH');
        };
        for(const row of [...plan.announcements,...plan.polls])if(row.author_id!==null)await checkProfile(row.author_id,row.school_id);
        for(const row of plan.votes)await checkProfile(row.voter_id,row.school_id);

        for(const row of plan.announcements){
          const published=toYdbSchoolPulseTimestamp(row.published_at),expires=toYdbSchoolPulseTimestamp(row.expires_at),created=toYdbSchoolPulseTimestamp(row.created_at);
          const event=row.event_starts_at===null?null:toYdbSchoolPulseTimestamp(row.event_starts_at);
          const existing=rows(await tx`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id = ${row.announcement_id} LIMIT 2;`);
          if(existing.length>1)abort('SCHOOL_ANNOUNCEMENT_TARGET_DUPLICATE');
          if(existing.length===1){
            let matches;
            if(row.author_id===null&&event===null)matches=rows(await tx`SELECT school_id = ${row.school_id} AS school,
              author_id IS NULL AS author,title = ${row.title} AS title,body = ${row.body} AS body,kind = ${row.kind} AS kind,
              event_starts_at IS NULL AS event,published_at = CAST(${published} AS Timestamp) AS published,
              expires_at = CAST(${expires} AS Timestamp) AS expires,created_at = CAST(${created} AS Timestamp) AS created
              FROM fam_school_announcements WHERE announcement_id = ${row.announcement_id} LIMIT 2;`);
            else if(row.author_id===null)matches=rows(await tx`SELECT school_id = ${row.school_id} AS school,
              author_id IS NULL AS author,title = ${row.title} AS title,body = ${row.body} AS body,kind = ${row.kind} AS kind,
              event_starts_at = CAST(${event} AS Timestamp) AS event,published_at = CAST(${published} AS Timestamp) AS published,
              expires_at = CAST(${expires} AS Timestamp) AS expires,created_at = CAST(${created} AS Timestamp) AS created
              FROM fam_school_announcements WHERE announcement_id = ${row.announcement_id} LIMIT 2;`);
            else if(event===null)matches=rows(await tx`SELECT school_id = ${row.school_id} AS school,
              author_id = ${row.author_id} AS author,title = ${row.title} AS title,body = ${row.body} AS body,kind = ${row.kind} AS kind,
              event_starts_at IS NULL AS event,published_at = CAST(${published} AS Timestamp) AS published,
              expires_at = CAST(${expires} AS Timestamp) AS expires,created_at = CAST(${created} AS Timestamp) AS created
              FROM fam_school_announcements WHERE announcement_id = ${row.announcement_id} LIMIT 2;`);
            else matches=rows(await tx`SELECT school_id = ${row.school_id} AS school,
              author_id = ${row.author_id} AS author,title = ${row.title} AS title,body = ${row.body} AS body,kind = ${row.kind} AS kind,
              event_starts_at = CAST(${event} AS Timestamp) AS event,published_at = CAST(${published} AS Timestamp) AS published,
              expires_at = CAST(${expires} AS Timestamp) AS expires,created_at = CAST(${created} AS Timestamp) AS created
              FROM fam_school_announcements WHERE announcement_id = ${row.announcement_id} LIMIT 2;`);
            if(matches.length!==1||Object.values(matches[0]).some(value=>value!==true))abort('SCHOOL_ANNOUNCEMENT_TARGET_CONFLICT');
            unchangedAnnouncements++;continue;
          }
          if(row.author_id===null&&event===null){
            await tx`INSERT INTO fam_school_announcements
              (announcement_id,school_id,author_id,title,body,kind,event_starts_at,published_at,expires_at,created_at)
              VALUES (${row.announcement_id},${row.school_id},CAST(NULL AS Utf8?),${row.title},${row.body},${row.kind},
                CAST(NULL AS Timestamp?),Unwrap(CAST(${published} AS Timestamp)),Unwrap(CAST(${expires} AS Timestamp)),
                Unwrap(CAST(${created} AS Timestamp)));`;
          }else if(row.author_id===null){
            await tx`INSERT INTO fam_school_announcements
              (announcement_id,school_id,author_id,title,body,kind,event_starts_at,published_at,expires_at,created_at)
              VALUES (${row.announcement_id},${row.school_id},CAST(NULL AS Utf8?),${row.title},${row.body},${row.kind},
                CAST(${event} AS Timestamp?),Unwrap(CAST(${published} AS Timestamp)),Unwrap(CAST(${expires} AS Timestamp)),
                Unwrap(CAST(${created} AS Timestamp)));`;
          }else if(event===null){
            await tx`INSERT INTO fam_school_announcements
              (announcement_id,school_id,author_id,title,body,kind,event_starts_at,published_at,expires_at,created_at)
              VALUES (${row.announcement_id},${row.school_id},CAST(${row.author_id} AS Utf8?),${row.title},${row.body},${row.kind},
                CAST(NULL AS Timestamp?),Unwrap(CAST(${published} AS Timestamp)),Unwrap(CAST(${expires} AS Timestamp)),
                Unwrap(CAST(${created} AS Timestamp)));`;
          }else{
            await tx`INSERT INTO fam_school_announcements
              (announcement_id,school_id,author_id,title,body,kind,event_starts_at,published_at,expires_at,created_at)
              VALUES (${row.announcement_id},${row.school_id},CAST(${row.author_id} AS Utf8?),${row.title},${row.body},${row.kind},
                CAST(${event} AS Timestamp?),Unwrap(CAST(${published} AS Timestamp)),Unwrap(CAST(${expires} AS Timestamp)),
                Unwrap(CAST(${created} AS Timestamp)));`;
          }
          insertedAnnouncements++;
        }

        for(const row of plan.polls){
          const closes=toYdbSchoolPulseTimestamp(row.closes_at),created=toYdbSchoolPulseTimestamp(row.created_at);
          const existing=rows(await tx`SELECT poll_id FROM fam_school_polls WHERE poll_id = ${row.poll_id} LIMIT 2;`);
          if(existing.length>1)abort('SCHOOL_POLL_TARGET_DUPLICATE');
          if(requireExistingPolls&&!existing.length)abort('SCHOOL_POLL_IMPORT_TARGET_POLL_MISSING');
          if(existing.length===1){
            const matches=row.author_id===null
              ? rows(await tx`SELECT school_id = ${row.school_id} AS school,author_id IS NULL AS author,
                  question = ${row.question} AS question,options_json = ${row.options_json} AS options,
                  closes_at = CAST(${closes} AS Timestamp) AS closes,created_at = CAST(${created} AS Timestamp) AS created
                FROM fam_school_polls WHERE poll_id = ${row.poll_id} LIMIT 2;`)
              : rows(await tx`SELECT school_id = ${row.school_id} AS school,author_id = ${row.author_id} AS author,
                  question = ${row.question} AS question,options_json = ${row.options_json} AS options,
                  closes_at = CAST(${closes} AS Timestamp) AS closes,created_at = CAST(${created} AS Timestamp) AS created
                FROM fam_school_polls WHERE poll_id = ${row.poll_id} LIMIT 2;`);
            if(matches.length!==1||Object.values(matches[0]).some(value=>value!==true))abort('SCHOOL_POLL_TARGET_CONFLICT');
            unchangedPolls++;continue;
          }
          if(row.author_id===null){
            await tx`INSERT INTO fam_school_polls (poll_id,school_id,author_id,question,options_json,closes_at,created_at)
              VALUES (${row.poll_id},${row.school_id},CAST(NULL AS Utf8?),${row.question},${row.options_json},
                Unwrap(CAST(${closes} AS Timestamp)),Unwrap(CAST(${created} AS Timestamp)));`;
          }else{
            await tx`INSERT INTO fam_school_polls (poll_id,school_id,author_id,question,options_json,closes_at,created_at)
              VALUES (${row.poll_id},${row.school_id},CAST(${row.author_id} AS Utf8?),${row.question},${row.options_json},
                Unwrap(CAST(${closes} AS Timestamp)),Unwrap(CAST(${created} AS Timestamp)));`;
          }
          insertedPolls++;
        }

        for(const row of plan.votes){
          const poll=rows(await tx`SELECT school_id,options_json FROM fam_school_polls WHERE poll_id = ${row.poll_id} LIMIT 2;`);
          if(poll.length!==1||poll[0].school_id!==row.school_id)abort('SCHOOL_PULSE_IMPORT_TARGET_POLL_MISSING');
          let options;try{options=JSON.parse(poll[0].options_json);}catch{abort('SCHOOL_PULSE_IMPORT_TARGET_POLL_INVALID');}
          if(!Array.isArray(options)||row.choice_index>=options.length)abort('SCHOOL_PULSE_IMPORT_TARGET_CHOICE_INVALID');
          const created=toYdbSchoolPulseTimestamp(row.created_at);
          const existing=rows(await tx`SELECT poll_id FROM fam_school_poll_votes WHERE poll_id = ${row.poll_id} AND voter_id = ${row.voter_id} LIMIT 2;`);
          if(existing.length>1)abort('SCHOOL_POLL_VOTE_TARGET_DUPLICATE');
          if(existing.length===1){
            const matches=rows(await tx`SELECT school_id = ${row.school_id} AS school,
              choice_index = ${row.choice_index} AS choice,created_at = CAST(${created} AS Timestamp) AS created
              FROM fam_school_poll_votes WHERE poll_id = ${row.poll_id} AND voter_id = ${row.voter_id} LIMIT 2;`);
            if(matches.length!==1||Object.values(matches[0]).some(value=>value!==true))abort('SCHOOL_POLL_VOTE_TARGET_CONFLICT');
            unchangedVotes++;continue;
          }
          await tx`INSERT INTO fam_school_poll_votes (poll_id,voter_id,school_id,choice_index,created_at)
            VALUES (${row.poll_id},${row.voter_id},${row.school_id},Unwrap(CAST(${row.choice_index} AS Uint32)),Unwrap(CAST(${created} AS Timestamp)));`;
          const confirmed=rows(await tx`SELECT school_id = ${row.school_id} AS school,
            choice_index = ${row.choice_index} AS choice,created_at = CAST(${created} AS Timestamp) AS created
            FROM fam_school_poll_votes WHERE poll_id = ${row.poll_id} AND voter_id = ${row.voter_id} LIMIT 2;`);
          if(confirmed.length!==1||Object.values(confirmed[0]).some(value=>value!==true))throw Error('school pulse vote import postcondition failed');
          insertedVotes++;
        }
        return {ok:true,code:'SCHOOL_PULSE_BATCH_IMPORTED',inserted:{announcements:insertedAnnouncements,polls:insertedPolls,votes:insertedVotes},
          unchanged:{announcements:unchangedAnnouncements,polls:unchangedPolls,votes:unchangedVotes},live_import_authorized:false};
      });
    }catch(error){if(typeof onError==='function')onError(error);return fail(importCodeOf(error)??'SCHOOL_PULSE_IMPORT_ROLLED_BACK');}
  }
  return Object.freeze({async importBatch(mapped){
    const clock=typeof now==='function'?now():null;
    const plan=prepare(mapped,allowedSchools,clock);if(!plan.ok)return plan;
    const size=batchSize;
    if(plan.announcements.length+plan.polls.length+plan.votes.length<=size)return importChunk(mapped,clock);
    const counts=()=>({announcements:0,polls:0,votes:0});
    const inserted=counts(),unchanged=counts();
    const pollById=new Map(plan.polls.map(row=>[row.poll_id,row]));
    const work=[];
    for(let i=0;i<plan.announcements.length;i+=size)
      work.push({announcements:plan.announcements.slice(i,i+size),polls:[],votes:[]});
    for(let i=0;i<plan.polls.length;i+=size)
      work.push({announcements:[],polls:plan.polls.slice(i,i+size),votes:[]});
    for(let i=0;i<plan.votes.length;i+=size){
      const votes=plan.votes.slice(i,i+size);
      const polls=[...new Set(votes.map(row=>row.poll_id))].map(id=>pollById.get(id));
      work.push({announcements:[],polls,votes,requireExistingPolls:true});
    }
    let completed=0;
    for(const {announcements,polls,votes,requireExistingPolls=false} of work){
      const result=await importChunk({...mapped,announcements,polls,votes},clock,{requireExistingPolls});
      if(!result.ok)return {...result,completed_batches:completed,inserted,unchanged};
      for(const key of Object.keys(inserted)){
        // Polls repeated alongside votes are verified, not counted again.
        if(key==='polls'&&requireExistingPolls)continue;
        inserted[key]+=result.inserted[key];unchanged[key]+=result.unchanged[key];
      }
      completed++;
    }
    return {ok:true,code:'SCHOOL_PULSE_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
  }});
}
