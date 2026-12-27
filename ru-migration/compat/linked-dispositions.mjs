import {MIGRATION_SOURCE_CATALOG} from './coordinated-migration-catalog.mjs';
import {createHash} from 'node:crypto';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const restartTables=MIGRATION_SOURCE_CATALOG.filter(row=>row.state==='restart').map(row=>row.table).sort();
const fail=code=>({ok:false,code,live_import_authorized:false});

// These sources have explicit exclusion or rebuild decisions. The receipts
// remain in the private migration plan. No old credentials,
// worker leases, signals or error counters are written to the target.
export function prepareLinkedDispositions(results,evidence){
  if(!Array.isArray(results)||!Array.isArray(evidence)||results.length!==restartTables.length+1)
    return fail('LINKED_DISPOSITION_COVERAGE_REQUIRED');
  const seen=new Set(),rows=[];
  for(const result of results){
    const table=result?.source_table;
    if(result?.ok!==true||result.live_import_authorized!==false||!hex.test(result.source_digest)
      ||seen.has(table))return fail('INVALID_LINKED_DISPOSITION');
    const proof=evidence.filter(item=>item?.tables?.includes(table));
    if(proof.length!==1||proof[0].digest!==result.source_digest||proof[0].payload_digest!==hash(result))
      return fail('LINKED_DISPOSITION_EVIDENCE_MISMATCH');
    seen.add(table);
    if(table==='public.school_accounts'){
      if(result.code!=='SCHOOL_ACCOUNT_DISPOSITION_REVIEWED'||!Array.isArray(result.receipts))
        return fail('INVALID_LINKED_SCHOOL_DISPOSITION');
      const ids=new Set();
      for(const row of result.receipts){
        if(!uuid.test(row.source_id)||!hex.test(row.source_sha256)||!uuid.test(row.reviewed_by)
          ||ids.has(row.source_id)||!['exclude','restricted_archive'].includes(row.disposition)
          ||(row.disposition==='exclude'?row.archive_receipt!==null:!hex.test(row.archive_receipt)))
          return fail('INVALID_LINKED_SCHOOL_DISPOSITION');
        ids.add(row.source_id);
      }
    }else if(!restartTables.includes(table)||result.code!=='RESTART_DISPOSITION_REVIEWED'
      ||result.disposition!=='rebuild_without_replay'||!uuid.test(result.reviewed_by)
      ||!Number.isSafeInteger(result.row_count)||result.row_count<0||result.row_count>10000)
      return fail('INVALID_LINKED_RESTART_DISPOSITION');
    rows.push(structuredClone(result));
  }
  if(!seen.has('public.school_accounts')||restartTables.some(table=>!seen.has(table)))
    return fail('LINKED_DISPOSITION_COVERAGE_REQUIRED');
  return {ok:true,code:'LINKED_DISPOSITIONS_PLAN',rows:rows.sort((a,b)=>a.source_table.localeCompare(b.source_table)),
    live_import_authorized:false};
}

// A durable, run-scoped receipt ledger. It contains hashes and counts only;
// private per-row decisions remain in the separately encrypted migration plan.
export function createLinkedDispositionVerifier(sql,{runId}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof runId!=='string'
      ||!/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId))throw new TypeError('isolated linked journal required');
  const fail=code=>({ok:false,code,live_import_authorized:false});
  const rows=result=>{if(!Array.isArray(result?.[0]))throw Error('invalid journal response');return result[0];};
  const expected=new Set(['public.school_accounts',...restartTables]);
  return {async importBatch(plan){
    if(plan?.code!=='LINKED_DISPOSITIONS_PLAN'||plan.live_import_authorized!==false
      ||!Array.isArray(plan.rows)||plan.rows.length!==expected.size
      ||new Set(plan.rows.map(row=>row?.source_table)).size!==expected.size
      ||plan.rows.some(row=>!row||!expected.has(row.source_table)||row.ok!==true
        ||row.live_import_authorized!==false||!hex.test(row.source_digest??'')
        ||(row.source_table==='public.school_accounts'
          ?row.code!=='SCHOOL_ACCOUNT_DISPOSITION_REVIEWED'||!Array.isArray(row.receipts)||row.receipts.length>500
          :row.code!=='RESTART_DISPOSITION_REVIEWED'||row.disposition!=='rebuild_without_replay'
            ||!uuid.test(row.reviewed_by??'')||!Number.isSafeInteger(row.row_count)||row.row_count<0||row.row_count>10000)))
      return fail('INVALID_LINKED_DISPOSITIONS_PLAN');
    const records=plan.rows.map(row=>({table:row.source_table,source:row.source_digest,
      count:row.source_table==='public.school_accounts'?row.receipts.length:row.row_count,
      decision:hash(row)}));
    try{
      return await sql.begin(async tx=>{
        const found=rows(await tx`SELECT source_table,source_digest,row_count,decision_digest
          FROM fam_linked_rehearsal_dispositions WHERE run_id=${runId} LIMIT 10;`);
        if((found.length!==0&&found.length!==records.length)||new Set(found.map(r=>r.source_table)).size!==found.length)
          return fail('LINKED_DISPOSITION_TARGET_CONFLICT');
        const byTable=new Map(found.map(row=>[row.source_table,row]));
        for(const [table,row] of byTable){
          const record=records.find(item=>item.table===table);
          if(!record||row.source_digest!==record.source||Number(row.row_count)!==record.count
            ||row.decision_digest!==record.decision)return fail('LINKED_DISPOSITION_TARGET_CONFLICT');
        }
        let inserted=0;
        for(const record of records)if(!byTable.has(record.table)){
          await tx`INSERT INTO fam_linked_rehearsal_dispositions
            (run_id,source_table,source_digest,row_count,decision_digest)
            VALUES (${runId},${record.table},${record.source},Unwrap(CAST(${record.count} AS Uint32)),${record.decision});`;
          inserted++;
        }
        const confirmed=rows(await tx`SELECT source_table,source_digest,row_count,decision_digest
          FROM fam_linked_rehearsal_dispositions WHERE run_id=${runId} LIMIT 10;`);
        if(confirmed.length!==records.length||records.some(record=>!confirmed.some(row=>
          row.source_table===record.table&&row.source_digest===record.source&&Number(row.row_count)===record.count
            &&row.decision_digest===record.decision)))throw Error('journal postcondition failed');
        return {ok:true,inserted,unchanged:records.length-inserted};
      });
    }catch{return fail('LINKED_DISPOSITION_JOURNAL_UNAVAILABLE');}
  }};
}
