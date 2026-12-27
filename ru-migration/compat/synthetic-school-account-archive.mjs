import {createHash} from 'node:crypto';
import {reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const fail=code=>({ok:false,code,live_cutover_authorized:false});

// This adapter cannot grant roles. It archives only explicitly reviewed
// synthetic rows, and returns receipts after authenticated readback.
export async function archiveSyntheticSchoolAccounts({environment,snapshotReader,readPayload,archive,decisions}={}){
  if(environment!=='synthetic'||typeof snapshotReader?.readSnapshot!=='function'||typeof readPayload!=='function'
    ||typeof archive?.archive!=='function'||typeof archive?.verify!=='function'||!Array.isArray(decisions)
    ||decisions.length>500)return fail('INVALID_SYNTHETIC_SCHOOL_ARCHIVE');
  let snapshot;
  try{snapshot=await snapshotReader.readSnapshot();}catch{return fail('SCHOOL_ACCOUNT_SOURCE_READ_FAILED');}
  if(!snapshot?.ok||!Array.isArray(snapshot.rows)||snapshot.rows.length!==decisions.length)
    return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  if(hash(JSON.stringify(['fam-ru-school-accounts-v1',snapshot.rows]))!==snapshot.snapshot_digest)
    return fail('INVALID_SCHOOL_ACCOUNT_SNAPSHOT');
  const byId=new Map();
  for(const d of decisions){
    if(!d||Object.keys(d).length!==3||!['source_id','source_sha256','reviewed_by'].every(k=>Object.hasOwn(d,k))
      ||!uuid.test(d.source_id??'')||!uuid.test(d.reviewed_by??'')||!hex.test(d.source_sha256??'')
      ||byId.has(d.source_id))return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
    byId.set(d.source_id,d);
  }
  if(snapshot.rows.some(row=>!byId.has(row.id)||byId.get(row.id).source_sha256!==row.source_sha256))
    return fail('SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  const receipts=[];
  for(const row of snapshot.rows){
    const d=byId.get(row.id);
    let payload,stored;
    try{
      payload=await readPayload({sourceId:row.id,sourceSha256:row.source_sha256});
      if(!Buffer.isBuffer(payload)||hash(payload)!==row.source_sha256)return fail('SCHOOL_ACCOUNT_SOURCE_CHANGED');
      stored=await archive.archive({sourceTable:'public.school_accounts',sourceId:row.id,
        sourceSha256:row.source_sha256,reviewedBy:d.reviewed_by,payload});
    }catch{return fail('SCHOOL_ACCOUNT_ARCHIVE_FAILED');}
    finally{if(Buffer.isBuffer(payload))payload.fill(0);}
    if(!stored?.ok||!hex.test(stored.receipt??''))return fail('SCHOOL_ACCOUNT_ARCHIVE_PROOF_REQUIRED');
    receipts.push({...d,disposition:'restricted_archive',archive_receipt:stored.receipt});
  }
  return reviewSchoolAccountDisposition({snapshotReader,decisions:receipts,
    verifyArchiveReceipt:input=>archive.verify({sourceTable:'public.school_accounts',...input})});
}
