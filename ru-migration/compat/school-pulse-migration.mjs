// Field and relationship mapping only. No source reads, YDB writes, or live authorization.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function timestampMicros(value){
  if(typeof value!=='string')return null;
  const match=TIMESTAMP.exec(value);
  if(!match)return null;
  const day=new Date(`${match[1]}T00:00:00.000Z`),millis=Date.parse(value);
  if(!Number.isFinite(millis)||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==match[1])return null;
  const fractionalMicros=(match[2]??'').padEnd(6,'0').slice(3);
  return BigInt(millis)*1000n+BigInt(fractionalMicros||'0');
}
const validTimestamp=value=>timestampMicros(value)!==null;
const nonemptyText=value=>typeof value==='string'&&value.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(value);
const boundedText=(value,min,max)=>nonemptyText(value)&&[...value.trim()].length>=min&&[...value].length<=max;

export function mapLegacySchoolPulse(input, options){
  if(!exact(input,['announcements','polls','votes'])||!exact(options,['profiles']))return fail('INVALID_SCHOOL_PULSE_INPUT');
  const {announcements,polls,votes}=input,{profiles}=options;
  if(!Array.isArray(announcements)||announcements.length>10000||!Array.isArray(polls)||polls.length>10000
      ||!Array.isArray(votes)||votes.length>10000||!Array.isArray(profiles))return fail('INVALID_SCHOOL_PULSE_INPUT');
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||typeof profile.user_id!=='string'||!UUID.test(profile.user_id)
        ||!nonemptyText(profile.school_id)||schoolByUser.has(profile.user_id))return fail('INVALID_SCHOOL_PULSE_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const authorFits=(authorId,schoolId)=>authorId===null||
    (typeof authorId==='string'&&UUID.test(authorId)&&schoolByUser.get(authorId)===schoolId);
  const announcementIds=new Set(),mappedAnnouncements=[];
  for(let index=0;index<announcements.length;index++){
    const row=announcements[index];
    const fields=['id','school_id','author_id','title','body','kind','event_starts_at','published_at','expires_at','created_at'];
    if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)||!nonemptyText(row.school_id)
        ||!authorFits(row.author_id,row.school_id)||!boundedText(row.title,4,90)||!boundedText(row.body,4,450)
        ||!['news','important','open_event'].includes(row.kind)||!validTimestamp(row.published_at)
        ||!validTimestamp(row.expires_at)||!validTimestamp(row.created_at))return {...fail('INVALID_ANNOUNCEMENT_ROW'),row_index:index};
    const published=timestampMicros(row.published_at),expires=timestampMicros(row.expires_at);
    if(expires<=published||expires>published+93n*24n*60n*60n*1000000n)return {...fail('INVALID_ANNOUNCEMENT_TIME_RANGE'),row_index:index};
    if(row.kind==='open_event'){
      const event=timestampMicros(row.event_starts_at);
      if(event===null||event<published||event>published+90n*24n*60n*60n*1000000n||expires<=event)return {...fail('INVALID_ANNOUNCEMENT_EVENT_TIME'),row_index:index};
    }else if(row.event_starts_at!==null)return {...fail('INVALID_ANNOUNCEMENT_EVENT_TIME'),row_index:index};
    if(announcementIds.has(row.id))return {...fail('DUPLICATE_ANNOUNCEMENT_ID'),row_index:index};
    announcementIds.add(row.id);
    mappedAnnouncements.push(Object.freeze({announcement_id:row.id,school_id:row.school_id,author_id:row.author_id,
      title:row.title,body:row.body,kind:row.kind,event_starts_at:row.event_starts_at,
      published_at:row.published_at,expires_at:row.expires_at,created_at:row.created_at}));
  }
  const pollById=new Map(),mappedPolls=[];
  for(let index=0;index<polls.length;index++){
    const row=polls[index],fields=['id','school_id','author_id','question','options','closes_at','created_at'];
    if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)||!nonemptyText(row.school_id)
        ||!authorFits(row.author_id,row.school_id)||!boundedText(row.question,8,140)||!Array.isArray(row.options)
        ||row.options.length<2||row.options.length>8||!row.options.every(option=>boundedText(option,2,70))
        ||!validTimestamp(row.closes_at)||!validTimestamp(row.created_at))return {...fail('INVALID_POLL_ROW'),row_index:index};
    const optionKeys=row.options.map(option=>option.trim().toLocaleLowerCase('ru-RU'));
    if(new Set(optionKeys).size!==optionKeys.length)return {...fail('DUPLICATE_POLL_OPTION'),row_index:index};
    const created=timestampMicros(row.created_at),closes=timestampMicros(row.closes_at);
    if(closes<=created||closes>created+14n*24n*60n*60n*1000000n)return {...fail('INVALID_POLL_TIME_RANGE'),row_index:index};
    if(pollById.has(row.id))return {...fail('DUPLICATE_POLL_ID'),row_index:index};
    const mapped=Object.freeze({poll_id:row.id,school_id:row.school_id,author_id:row.author_id,question:row.question,
      options_json:JSON.stringify(row.options),closes_at:row.closes_at,created_at:row.created_at});
    pollById.set(row.id,{source:row,mapped});mappedPolls.push(mapped);
  }
  const votePairs=new Set(),mappedVotes=[];
  for(let index=0;index<votes.length;index++){
    const row=votes[index];
    if(!exact(row,['poll_id','voter_id','choice_index','created_at'])||typeof row.poll_id!=='string'||!UUID.test(row.poll_id)
        ||typeof row.voter_id!=='string'||!UUID.test(row.voter_id)||!Number.isInteger(row.choice_index)
        ||row.choice_index<0||row.choice_index>7||!validTimestamp(row.created_at))return {...fail('INVALID_POLL_VOTE_ROW'),row_index:index};
    const poll=pollById.get(row.poll_id);
    if(!poll)return {...fail('UNKNOWN_VOTE_POLL'),row_index:index};
    if(schoolByUser.get(row.voter_id)!==poll.source.school_id||row.choice_index>=poll.source.options.length)
      return {...fail('POLL_VOTE_LINK_MISMATCH'),row_index:index};
    const created=timestampMicros(row.created_at);
    if(created<timestampMicros(poll.source.created_at)||created>=timestampMicros(poll.source.closes_at))
      return {...fail('POLL_VOTE_TIME_RANGE'),row_index:index};
    const key=JSON.stringify([row.poll_id,row.voter_id]);
    if(votePairs.has(key))return {...fail('DUPLICATE_POLL_VOTE'),row_index:index};
    votePairs.add(key);
    mappedVotes.push(Object.freeze({poll_id:row.poll_id,voter_id:row.voter_id,school_id:poll.source.school_id,
      choice_index:row.choice_index,created_at:row.created_at}));
  }
  mappedAnnouncements.sort((a,b)=>a.announcement_id.localeCompare(b.announcement_id));
  mappedPolls.sort((a,b)=>a.poll_id.localeCompare(b.poll_id));
  mappedVotes.sort((a,b)=>a.poll_id.localeCompare(b.poll_id)||a.voter_id.localeCompare(b.voter_id));
  return Object.freeze({ok:true,code:'SCHOOL_PULSE_MAPPING_READY',announcements:Object.freeze(mappedAnnouncements),
    polls:Object.freeze(mappedPolls),votes:Object.freeze(mappedVotes),live_import_authorized:false});
}
