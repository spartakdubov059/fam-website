import { createHash } from 'node:crypto';
import { mapLegacySchoolPulse } from './school-pulse-migration.mjs';

const ANNOUNCEMENT_FIELDS=Object.freeze(['id','school_id','author_id','title','body','kind','event_starts_at','published_at','expires_at','created_at']);
const POLL_FIELDS=Object.freeze(['id','school_id','author_id','question','options','closes_at','created_at']);
const VOTE_FIELDS=Object.freeze(['poll_id','voter_id','choice_index','created_at']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=value=>createHash('sha256').update(JSON.stringify(['fam-ru-school-pulse-source-v1',value])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const ANNOUNCEMENTS_SQL=`SELECT id,school_id,author_id,title,body,kind,${TIME('event_starts_at')} AS event_starts_at,
  ${TIME('published_at')} AS published_at,${TIME('expires_at')} AS expires_at,${TIME('created_at')} AS created_at
  FROM public.fam_school_announcements WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const POLLS_SQL=`SELECT id,school_id,author_id,question,options,${TIME('closes_at')} AS closes_at,${TIME('created_at')} AS created_at
  FROM public.fam_school_polls WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const VOTES_SQL=`SELECT poll_id,voter_id,choice_index,${TIME('created_at')} AS created_at FROM public.fam_school_poll_votes
  WHERE ($1::uuid IS NULL OR (poll_id,voter_id) > ($1::uuid,$2::uuid)) ORDER BY poll_id ASC,voter_id ASC LIMIT $3`;
const PROFILES_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','announcements','polls','votes','profiles','snapshotDigest'])&&value.ok===true
  &&['announcements','polls','votes','profiles'].every(key=>Array.isArray(value[key]))
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest)
  &&value.snapshotDigest===digest({announcements:value.announcements,polls:value.polls,votes:value.votes,profiles:value.profiles});

async function readIdPages(query,{sql,fields,pageSize,maxRows,kind}){
  const rows=[];let after=null;
  for(;;){
    let result;
    try{result=await query(sql,[after,pageSize]);}catch{throw sourceError(`${kind}_SOURCE_READ_FAILED`);}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError(`${kind}_SOURCE_PAGE_INVALID`);
    if(rows.length+result.rows.length>maxRows)throw sourceError(`${kind}_SOURCE_TOO_LARGE`);
    if(!result.rows.length)break;
    const key='id';
    for(const row of result.rows){
      if(!exact(row,fields)||typeof row[key]!=='string'||(after!==null&&row[key]<=after)
          ||(rows.length&&row[key]<=rows.at(-1)[key]))throw sourceError(`${kind}_SOURCE_PAGINATION_INVALID`);
      rows.push(row);
    }
    after=rows.at(-1)[key];if(result.rows.length<pageSize)break;
  }
  return rows;
}

async function readVotes(query,{pageSize,maxRows}){
  const rows=[];let afterPoll=null,afterVoter=null;
  for(;;){
    let result;
    try{result=await query(VOTES_SQL,[afterPoll,afterVoter,pageSize]);}catch{throw sourceError('POLL_VOTE_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('POLL_VOTE_SOURCE_PAGE_INVALID');
    if(rows.length+result.rows.length>maxRows)throw sourceError('POLL_VOTE_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,VOTE_FIELDS)||typeof row.poll_id!=='string'||typeof row.voter_id!=='string'
          ||(afterPoll!==null&&(row.poll_id<afterPoll||(row.poll_id===afterPoll&&row.voter_id<=afterVoter)))
          ||(rows.length&&(row.poll_id<rows.at(-1).poll_id
            ||(row.poll_id===rows.at(-1).poll_id&&row.voter_id<=rows.at(-1).voter_id))))
        throw sourceError('POLL_VOTE_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    afterPoll=rows.at(-1).poll_id;afterVoter=rows.at(-1).voter_id;
    if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Reads related announcements, polls, votes and only their referenced profile
// keys in one bounded PostgreSQL snapshot; no voter names or emails are selected.
export function createPostgresSchoolPulseSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SCHOOL_PULSE_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('SCHOOL_PULSE_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const announcements=await readIdPages(client.query.bind(client),{sql:ANNOUNCEMENTS_SQL,fields:ANNOUNCEMENT_FIELDS,pageSize,maxRows,kind:'ANNOUNCEMENT'});
      const polls=await readIdPages(client.query.bind(client),{sql:POLLS_SQL,fields:POLL_FIELDS,pageSize,maxRows,kind:'POLL'});
      const votes=await readVotes(client.query.bind(client),{pageSize,maxRows});
      const profileIds=[...new Set([
        ...announcements.map(row=>row.author_id).filter(Boolean),...polls.map(row=>row.author_id).filter(Boolean),
        ...votes.map(row=>row.voter_id),
      ])];
      let profiles=[];
      if(profileIds.length){
        const result=await client.query(PROFILES_SQL,[profileIds]);
        if(!Array.isArray(result?.rows)||result.rows.length>profileIds.length
            ||result.rows.some(row=>!exact(row,['id','school_id'])))throw sourceError('SCHOOL_PULSE_PROFILE_ROWS_INVALID');
        profiles=result.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      const values={announcements,polls,votes,profiles};
      return Object.freeze({ok:true,...Object.fromEntries(Object.entries(values).map(([key,rows])=>[key,Object.freeze(rows)])),
        snapshotDigest:digest(values)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'SCHOOL_PULSE_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

export async function exportLegacySchoolPulse({snapshotReader,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SCHOOL_PULSE_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'SCHOOL_PULSE_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'SCHOOL_PULSE_SOURCE_READ_FAILED');
  }catch{return fail('SCHOOL_PULSE_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_SCHOOL_PULSE_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest
      ||['announcements','polls','votes','profiles'].some(key=>first[key].length!==second[key].length))
    return fail('SCHOOL_PULSE_SOURCE_CHANGED_DURING_EXPORT');
  const mapping=mapLegacySchoolPulse({announcements:second.announcements,polls:second.polls,votes:second.votes},
    {profiles:second.profiles.map(row=>({user_id:row.id,school_id:row.school_id}))});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'SCHOOL_PULSE_SOURCE_EXPORTED',source_tables:Object.freeze([
    'public.fam_school_announcements','public.fam_school_polls','public.fam_school_poll_votes','public.profiles']),
    row_counts:Object.freeze({announcements:mapping.announcements.length,polls:mapping.polls.length,votes:mapping.votes.length}),
    source_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
