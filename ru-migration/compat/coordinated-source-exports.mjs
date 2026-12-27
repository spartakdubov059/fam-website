import { createHash } from 'node:crypto';
import { withCoordinatedSourceSnapshot } from './coordinated-source-snapshot.mjs';

const tableName = /^(public|private)\.[a-z][a-z0-9_]*$/;
const catalogName = /^(?:(?:public|private)\.[a-z][a-z0-9_]{0,62}|auth\.users)$/;
const sha = /^[a-f0-9]{64}$/;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => Object.freeze({ok:false, code, live_import_authorized:false});

// The caller supplies the reviewed source-table scope and trusted exporter
// functions. No source connections or live migration authorization are created here.
export async function exportCoordinatedSources({pool, requiredTables, jobs, maxDurationMs=60000, validateScope}={}) {
  if (!Array.isArray(requiredTables) || !requiredTables.length || requiredTables.length > 100
      || requiredTables.some(t=>typeof t!=='string'||!tableName.test(t))
      || new Set(requiredTables).size!==requiredTables.length || !Array.isArray(jobs) || !jobs.length
      || (validateScope!==undefined && typeof validateScope!=='function'))
    return fail('INVALID_COORDINATED_EXPORT_SCOPE');
  const expected=new Set(requiredTables), covered=new Set();
  for (const job of jobs) {
    if (!job || !Array.isArray(job.tables) || !job.tables.length || typeof job.export!=='function')
      return fail('INVALID_COORDINATED_EXPORT_SCOPE');
    const references=job.references??[];
    if (!Array.isArray(references) || new Set(references).size!==references.length
        || references.some(table=>!expected.has(table)||job.tables.includes(table)))
      return fail('COORDINATED_EXPORT_REFERENCE_OUTSIDE_SCOPE');
    for (const table of job.tables) {
      if (!expected.has(table) || covered.has(table)) return fail('COORDINATED_EXPORT_SCOPE_MISMATCH');
      covered.add(table);
    }
  }
  if (covered.size!==expected.size) return fail('COORDINATED_EXPORT_SCOPE_MISMATCH');
  try {
    return await withCoordinatedSourceSnapshot(pool, async scopedPool => {
      let scopeDigest;
      if(validateScope){
        const scope=await validateScope(scopedPool);
        if(!scope?.ok){
          // Return relation names for operator reconciliation, never row contents.
          const names = value => Array.isArray(value) && value.length <= 1000
            && value.every(name => typeof name === 'string' && catalogName.test(name))
            ? [...new Set(value)].sort() : undefined;
          const missing = names(scope?.missing), unexpected = names(scope?.unexpected);
          return {...fail('COORDINATED_SOURCE_CATALOG_MISMATCH'),
            reason:typeof scope?.code==='string' && /^[A-Z0-9_]{1,100}$/.test(scope.code)
              ? scope.code : 'SOURCE_SCOPE_UNVERIFIED',
            ...(missing ? {missing} : {}), ...(unexpected ? {unexpected} : {}),
            ...(Array.isArray(scope?.differences)?{differences:scope.differences}:{})};
        }
        if(typeof scope.digest==='string'&&sha.test(scope.digest))scopeDigest=scope.digest;
      }
      const exports=[], evidence=[];
      for (const job of jobs) {
        const result=await job.export(scopedPool);
        if (!result?.ok || result.live_import_authorized!==false) return {
          ...fail('COORDINATED_SOURCE_EXPORT_FAILED'),tables:[...job.tables],
          reason:typeof result?.code==='string'&&/^[A-Z0-9_]{1,100}$/.test(result.code)?result.code:'EXPORT_UNVERIFIED',
        };
        const names=result.source_tables ?? (result.source_table ? [result.source_table] : []);
        const references=job.references??[];
        const declared=[...new Set([...job.tables,...references])];
        if (!Array.isArray(names) || names.length !== declared.length
            || new Set(names).size !== names.length || !declared.every(t=>names.includes(t)))
          return fail('COORDINATED_SOURCE_EVIDENCE_MISMATCH');
        const digest=result.snapshot_digest ?? result.source_digest;
        if (typeof digest!=='string' || !sha.test(digest)) return fail('COORDINATED_SOURCE_EVIDENCE_MISMATCH');
        exports.push(result);
        // Bind the mapped payload as well as the source snapshot. A source
        // digest alone cannot detect a changed mapping after export.
        evidence.push({tables:[...job.tables].sort(),digest,payload_digest:hash(result)});
      }
      evidence.sort((a,b)=>a.tables[0].localeCompare(b.tables[0]));
      const manifestDigest=hash(['fam-ru-coordinated-export-v3',scopeDigest??null,evidence]);
      return Object.freeze({ok:true,code:'COORDINATED_SOURCES_EXPORTED',exports:Object.freeze(exports),
        evidence:Object.freeze(evidence),...(scopeDigest?{scope_digest:scopeDigest}:{}),
        manifest_digest:manifestDigest,live_import_authorized:false});
    },{maxDurationMs});
  } catch { return fail('COORDINATED_SOURCE_SNAPSHOT_FAILED'); }
}
