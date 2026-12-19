import {createHash} from 'node:crypto';

// Operational state must never be replayed as executable work or active leases.
// Only a count and a content-bound digest leave PostgreSQL.
const tables=new Set(['private.fam_agent_tasks','private.fam_site_error_counts','private.fam_agent_inspector_signals']);
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>({ok:false,code,live_import_authorized:false});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createPostgresRestartSourceReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async inspect(table){
    if(!tables.has(table))return fail('UNSUPPORTED_RESTART_SOURCE');
    let client,begun=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      await client.query("SELECT set_config('TimeZone','UTC',true)");
      // Identifier is selected exclusively from the fixed allowlist above.
      const result=await client.query(`SELECT count(*)::text AS row_count,
        encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash),''),'UTF8')),'hex') AS content_hash
        FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash
          FROM ${table} t LIMIT 10001) bounded`);
      const row=result?.rows?.[0],count=Number(row?.row_count);
      if(!Number.isSafeInteger(count)||count<0||count>10000||!hex.test(row?.content_hash??'')){
        await client.query('ROLLBACK');begun=false;return fail('RESTART_SOURCE_LIMIT_OR_DIGEST_INVALID');
      }
      await client.query('COMMIT');begun=false;
      return {ok:true,source_table:table,row_count:count,source_digest:hash(['fam-ru-restart-source-v1',table,count,row.content_hash]),
        live_import_authorized:false};
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('RESTART_SOURCE_READ_FAILED');
    }finally{try{client?.release();}catch{}}
  }});
}

// Review receipts record a decision only. Reviewer authority must be established
// separately. No task, lease, signal, or error payload is copied to the target.
export async function reviewRestartSource({reader,table,decision}={}){
  if(!tables.has(table)||typeof reader?.inspect!=='function'||!decision
    ||Object.keys(decision).length!==4||decision.table!==table||!hex.test(decision.source_digest??'')
    ||!uuid.test(decision.reviewed_by??'')||decision.disposition!=='rebuild_without_replay')
    return fail('RESTART_REVIEW_REQUIRED');
  const snapshot=await reader.inspect(table);
  if(!snapshot?.ok||snapshot.source_table!==table||snapshot.live_import_authorized!==false
    ||snapshot.source_digest!==decision.source_digest||!Number.isSafeInteger(snapshot.row_count))
    return fail('RESTART_SOURCE_CHANGED_OR_UNVERIFIED');
  return {ok:true,code:'RESTART_DISPOSITION_REVIEWED',source_table:table,source_digest:snapshot.source_digest,
    row_count:snapshot.row_count,disposition:decision.disposition,reviewed_by:decision.reviewed_by,live_import_authorized:false};
}
