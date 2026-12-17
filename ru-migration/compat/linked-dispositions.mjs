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

export function createLinkedDispositionVerifier(){
  return {async importBatch(plan){
    // The full payload is bound into the checkpoint digest. This step only
    // records reviewed dispositions and never replays their source data.
    if(plan?.code!=='LINKED_DISPOSITIONS_PLAN'||!Array.isArray(plan.rows)||plan.rows.length!==restartTables.length+1
      ||new Set(plan.rows.map(row=>row.source_table)).size!==plan.rows.length
      ||!['public.school_accounts',...restartTables].every(table=>plan.rows.some(row=>row.source_table===table)))
      return fail('INVALID_LINKED_DISPOSITIONS_PLAN');
    return {ok:true,inserted:0,unchanged:plan.rows.length};
  }};
}
