import {readFileSync} from 'node:fs';
import {exportCoordinatedSources} from './coordinated-source-exports.mjs';
import {inspectSourceSchemaShape} from './source-schema-shape.mjs';
import {verifySourceSecurityReview} from './source-security-metadata.mjs';

const manifest=JSON.parse(readFileSync(new URL('./source-export-coverage.json',import.meta.url),'utf8'));
// Supplemental entries may describe an already catalogued table. They never add a second job.
const catalog=new Map();
for(const entry of [...manifest.tables,...manifest.supplemental]){
  const previous=catalog.get(entry.table);
  const job=entry.state==='restart'?'restart:'+entry.table:entry.artifact;
  if(previous&&(previous.state!==entry.state||previous.job!==job))throw Error('conflicting migration catalog');
  catalog.set(entry.table,Object.freeze({table:entry.table,state:entry.state,job}));
}
export const MIGRATION_SOURCE_CATALOG=Object.freeze([...catalog.values()].sort((a,b)=>a.table.localeCompare(b.table)));
const fail=code=>({ok:false,code,live_import_authorized:false});
// These readers also consult identity/listing rows to validate relationships.
// Reference reads do not count as a second export of those tables.
const referenceTables=Object.freeze({
  'event-registration-source-export.mjs':['public.listings','public.profiles'],
  'school-pulse-source-export.mjs':['public.profiles'],
  'school-role-request-source-export.mjs':['public.profiles'],
  'submission-quota-source-export.mjs':['public.profiles'],
});

// pg_catalog exposes relation names even when the restricted role cannot read rows.
// The source must be a PostgreSQL connection bound to the coordinated snapshot.
export async function inspectMigrationSourceCatalog(pool){
  let client,begun=false;
  try{
    client=await pool.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
    const result=await client.query(`SELECT n.nspname AS schema_name,c.relname AS table_name
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p') AND (n.nspname IN ('public','private')
        OR (n.nspname='auth' AND c.relname='users'))
      ORDER BY n.nspname,c.relname`);
    if(!Array.isArray(result?.rows)||result.rows.length>1000)throw Error('invalid source catalog');
    const names=result.rows.map(row=>{
      if(!['public','private','auth'].includes(row.schema_name)||typeof row.table_name!=='string'
        ||!/^[a-z][a-z0-9_]*$/.test(row.table_name))throw Error('invalid source relation');
      return row.schema_name+'.'+row.table_name;
    });
    if(new Set(names).size!==names.length)throw Error('duplicate source relation');
    await client.query('COMMIT');begun=false;
    const expected=new Set([...catalog.keys(),'auth.users']),actual=new Set(names);
    const missing=[...expected].filter(name=>!actual.has(name)).sort();
    const unexpected=[...actual].filter(name=>!expected.has(name)).sort();
    if(missing.length||unexpected.length)return {...fail('SOURCE_CATALOG_REVIEW_REQUIRED'),missing,unexpected};
    return {ok:true,code:'SOURCE_CATALOG_MATCHED',table_count:catalog.size,auxiliary_tables:['auth.users'],live_import_authorized:false};
  }catch{
    if(begun)try{await client.query('ROLLBACK');}catch{}
    return fail('SOURCE_CATALOG_READ_FAILED');
  }finally{try{client?.release();}catch{}}
}

// Jobs are trusted, reviewed adapters keyed by the catalog artifact (or restart:<table>).
// Every source is assigned once. Missing restart adapters and unresolved entries block
// the entire export. This does not authorize live access or perform a cutover.
export async function exportCompleteMigrationSources({pool,adapters,schemaSecurityReview,schemaSecurityVerification,maxDurationMs=60000}={}){
  if(!adapters||typeof adapters!=='object'||Array.isArray(adapters))return fail('INVALID_MIGRATION_ADAPTERS');
  if(MIGRATION_SOURCE_CATALOG.some(row=>row.state==='unresolved'||!row.job))return fail('MIGRATION_CATALOG_UNRESOLVED');
  const groups=new Map();
  for(const row of MIGRATION_SOURCE_CATALOG){
    if(!groups.has(row.job))groups.set(row.job,[]);
    groups.get(row.job).push(row.table);
  }
  const supplied=Object.keys(adapters);
  if(supplied.length!==groups.size||supplied.some(key=>!groups.has(key))
    ||[...groups.keys()].some(key=>typeof adapters[key]!=='function'))return fail('MIGRATION_ADAPTER_COVERAGE_REQUIRED');
  // Source relationship maps must be built from this same pinned snapshot.
  const priority=['school-catalog-source-export.mjs','legacy-profile-source-export.mjs','listing-source-export.mjs','idea-source-export.mjs'];
  const ordered=[...groups].sort(([a],[b])=>{
    const rank=key=>priority.includes(key)?priority.indexOf(key):priority.length;
    return rank(a)-rank(b);
  });
  const jobs=ordered.map(([key,tables])=>({tables,references:referenceTables[key]??[],async export(scopedPool){
    const result=await adapters[key](scopedPool);
    // Adapters must explicitly report all assigned sources, including auxiliary
    // sources read by a grouped exporter. Never infer coverage from a filename.
    return result;
  }}));
  return exportCoordinatedSources({pool,requiredTables:[...catalog.keys()],jobs,maxDurationMs,
    validateScope:async scopedPool=>{
      const catalogCheck=await inspectMigrationSourceCatalog(scopedPool);
      if(!catalogCheck.ok)return catalogCheck;
      const shape=await inspectSourceSchemaShape(scopedPool);
      if(!shape.ok)return shape;
      return verifySourceSecurityReview(scopedPool,schemaSecurityReview,schemaSecurityVerification);
    }});
}
