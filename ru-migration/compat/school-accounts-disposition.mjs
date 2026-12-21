import {createHash} from 'node:crypto';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const hash=rows=>createHash('sha256').update(JSON.stringify(['fam-ru-school-accounts-v1',rows])).digest('hex');
// Names and identity values stay inside PostgreSQL. The digest covers every
// source field, including the verification flag. It grants no permissions.
// The exact UTF-8 PostgreSQL representation is also used by the restricted
// archive reader. Never reconstruct it from JavaScript dates or UUID coercions.
const SOURCE_VALUE=`jsonb_build_array(id::text,user_id::text,school_id::text,
  account_name,is_verified,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text`;
const SQL=`SELECT id,encode(sha256(convert_to(${SOURCE_VALUE},'UTF8')),'hex') AS source_sha256
  FROM public.school_accounts WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;

export function createPostgresSchoolAccountReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=500}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>500)return fail('INVALID_SCHOOL_ACCOUNT_CONFIG');
    let client,begun=false;
    try{
      client=await pool.connect();await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      const rows=[];let after=null;
      for(;;){
        const page=await client.query(SQL,[after,pageSize]);
        if(!Array.isArray(page?.rows)||page.rows.length>pageSize||rows.length+page.rows.length>maxRows)throw Error();
        for(const row of page.rows){
          if(!exact(row,['id','source_sha256'])||!uuid.test(row.id)||!hex.test(row.source_sha256)
            ||(rows.length&&row.id<=rows.at(-1).id))throw Error();
          rows.push(row);
        }
        if(page.rows.length<pageSize)break;
        after=rows.at(-1).id;
      }
      await client.query('COMMIT');begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),snapshot_digest:hash(rows)});
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('SCHOOL_ACCOUNT_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

// There is no established RU role mapping for this legacy table. A reviewed
// exclusion or independently verified restricted archive is required per row.
// The verifier must check actual encrypted archive content and retention.
export async function reviewSchoolAccountDisposition({snapshotReader,decisions,verifyArchiveReceipt,
  pageSize=100,maxRows=500}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(decisions))
    return fail('INVALID_SCHOOL_ACCOUNT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
  }catch{return fail('SCHOOL_ACCOUNT_SOURCE_READ_FAILED');}
  for(const snapshot of [first,second]){
    if(!snapshot?.ok)return fail(snapshot?.code??'SCHOOL_ACCOUNT_SOURCE_READ_FAILED');
    if(!Array.isArray(snapshot.rows)||hash(snapshot.rows)!==snapshot.snapshot_digest)
      return fail('INVALID_SCHOOL_ACCOUNT_SNAPSHOT');
  }
  if(first.snapshot_digest!==second.snapshot_digest)return fail('SCHOOL_ACCOUNT_SOURCE_CHANGED');
  if(decisions.length!==second.rows.length)return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  const byId=new Map();
  for(const d of decisions){
    if(!exact(d,['source_id','source_sha256','reviewed_by','disposition','archive_receipt'])
      ||!uuid.test(d.source_id)||!uuid.test(d.reviewed_by)||!hex.test(d.source_sha256)
      ||!['exclude','restricted_archive'].includes(d.disposition)||byId.has(d.source_id)
      ||(d.disposition==='exclude'&&d.archive_receipt!==null))return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
    byId.set(d.source_id,d);
  }
  const receipts=[];
  for(const row of second.rows){
    const d=byId.get(row.id);
    if(!d||d.source_sha256!==row.source_sha256)return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
    if(d.disposition==='restricted_archive'){
      if(typeof verifyArchiveReceipt!=='function'||typeof d.archive_receipt!=='string'||!hex.test(d.archive_receipt))
        return fail('SCHOOL_ACCOUNT_ARCHIVE_PROOF_REQUIRED');
      try{
        if(await verifyArchiveReceipt({sourceId:row.id,sourceSha256:row.source_sha256,reviewedBy:d.reviewed_by,receipt:d.archive_receipt})!==true)
          return fail('SCHOOL_ACCOUNT_ARCHIVE_PROOF_REQUIRED');
      }catch{return fail('SCHOOL_ACCOUNT_ARCHIVE_PROOF_REQUIRED');}
    }
    receipts.push(Object.freeze({source_id:row.id,source_sha256:row.source_sha256,disposition:d.disposition,
      reviewed_by:d.reviewed_by,archive_receipt:d.archive_receipt}));
  }
  return Object.freeze({ok:true,code:'SCHOOL_ACCOUNT_DISPOSITION_REVIEWED',source_table:'public.school_accounts',
    source_digest:second.snapshot_digest,receipts:Object.freeze(receipts),live_import_authorized:false});
}

// Explicit synthetic-only path for rehearsing encrypted archival. The caller
// must establish the isolated database and independent reviewer authority.
export function createSyntheticSchoolAccountPayloadReader(pool,{environment}={}){
  if(environment!=='synthetic'||typeof pool?.connect!=='function')
    throw new TypeError('isolated synthetic PostgreSQL required');
  return async function readPayload({sourceId,sourceSha256}={}){
    if(!uuid.test(sourceId??'')||!hex.test(sourceSha256??''))return null;
    let client,begun=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      const result=await client.query(`SELECT CASE WHEN octet_length(convert_to(${SOURCE_VALUE},'UTF8')) <= 2097152
        THEN ${SOURCE_VALUE} ELSE NULL END AS payload
        FROM public.school_accounts WHERE id=$1::uuid LIMIT 2`,[sourceId]);
      if(!Array.isArray(result?.rows)||result.rows.length!==1||typeof result.rows[0].payload!=='string')throw Error();
      const bytes=Buffer.from(result.rows[0].payload,'utf8');
      if(!bytes.length||bytes.length>2*1024*1024||createHash('sha256').update(bytes).digest('hex')!==sourceSha256)throw Error();
      await client.query('COMMIT');begun=false;
      return bytes;
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return null;
    }finally{try{client?.release?.();}catch{}}
  };
}
