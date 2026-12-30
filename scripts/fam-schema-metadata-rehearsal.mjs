// Trusted local snapshots only. No network connection or production access.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';

async function main() {
  if (![5, 7].includes(process.argv.length)) throw new Error('invalid_arguments');
  const readSnapshot = path => {
    if (statSync(path).size > 10_000_000) throw new Error('snapshot_too_large');
    const bytes = readFileSync(path);
    const checksumPath = existsSync(path + '.sha256') ? path + '.sha256' : path.replace(/\.json$/, '.sha256');
    const expected = readFileSync(checksumPath, 'utf8').trim().split(/\s+/)[0];
    if (!/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error('snapshot_checksum_mismatch');
    return JSON.parse(bytes.toString('utf8'));
  };
  const snapshot = readSnapshot(process.argv[2]);
  const supplement = readSnapshot(process.argv[3]);
  const triggerDependencies = readSnapshot(process.argv[4]);
  if (snapshot.format !== 'fam-schema-metadata-v1' || supplement.format !== 'fam-schema-supplement-v1' ||
      !Array.isArray(triggerDependencies)) throw new Error('invalid_snapshot');
  const s = snapshot.sections, extra = supplement.sections;
  const moduleName = process.env.FAM_PGLITE_MODULE;
  const { PGlite } = await import(moduleName && isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName || '@electric-sql/pglite');
  const db = await PGlite.create();
const qi = s => '"'+String(s).replaceAll('"','""')+'"';
const fq = x => qi(x.schema)+'.'+qi(x.name);
const results = {}, failures = [];
async function run(kind, name, sql) {
  try { await db.exec(sql); results[kind]=(results[kind]||0)+1; return true; }
  catch(e) { failures.push({kind,name,code:e.code||'unknown'}); return false; }
}
// The two key-only dependency tables below are scaffolds, not restored user data.
await db.exec('create schema private; create schema auth; create table auth.users(id uuid primary key); create table public.schools(id text primary key); create role anon; create role authenticated; create role service_role bypassrls; set check_function_bodies=off;');


for(const t of s.tables) {
  const cols=s.columns.filter(c=>c.schema===t.schema&&c.name===t.name).sort((a,b)=>a.position-b.position);
  await run('tables',fq(t),'create table '+fq(t)+' ('+cols.map(c=>qi(c.column_name)+' '+c.type+(c.not_null?' not null':'')).join(',')+');');
}
// Identity columns need their sequence semantics, not just their NOT NULL type.
for(const c of s.columns.filter(c=>c.identity)) {
  const mode={a:'always',d:'by default'}[c.identity];
  if(!mode) { failures.push({kind:'identity',name:fq(c)+'.'+c.column_name,code:'unsupported_identity'}); continue; }
  await run('identities',fq(c)+'.'+c.column_name,'alter table '+fq(c)+' alter column '+qi(c.column_name)+' add generated '+mode+' as identity;');
}
for(const c of s.columns.filter(c=>c.generated)) failures.push({kind:'generated_column',name:fq(c)+'.'+c.column_name,code:'unsupported_generated'});
for(const f of s.functions) await run('functions',fq(f)+'('+f.arguments+')',f.definition);
for(const f of triggerDependencies) await run('trigger_dependencies',fq(f),f.definition);
for(const c of s.columns.filter(c=>c.default_expression)) await run('defaults',fq(c)+'.'+c.column_name,'alter table '+fq(c)+' alter column '+qi(c.column_name)+' set default '+c.default_expression+';');
const constraints=[...s.constraints].sort((a,b)=>Number(a.definition.startsWith('FOREIGN KEY'))-Number(b.definition.startsWith('FOREIGN KEY')));
for(const c of constraints) {
  if(c.definition.startsWith('FOREIGN KEY')) {
    const ref=/references\s+([^ (]+)/i.exec(c.definition)?.[1]?.replaceAll('"','');
    const known=s.tables.some(t=>t.schema+'.'+t.name===ref || t.schema==='public'&&t.name===ref);
    if(!known && !['auth.users','schools','public.schools'].includes(ref)){failures.push({kind:'external_foreign_key',name:fq(c)+'.'+c.constraint_name,code:'dependency_not_in_snapshot'});continue;}
  }
  await run('constraints',fq(c)+'.'+c.constraint_name,'alter table '+fq(c)+' add constraint '+qi(c.constraint_name)+' '+c.definition+';');
}
for(const i of s.indexes) {
  const name=/^CREATE (?:UNIQUE )?INDEX (\S+) ON /i.exec(i.definition)?.[1];
  if(name && (await db.query('select to_regclass($1) is not null as exists',[qi(i.schema)+'.'+name])).rows[0].exists){results.constraint_indexes=(results.constraint_indexes||0)+1;continue;}
  await run('indexes',fq(i),i.definition);
}
for(const t of s.triggers) await run('triggers',fq(t)+'.'+t.trigger_name,t.definition);
const roleNames=new Map(extra.policy_roles.map(x=>[x.oid,x.name]));roleNames.set('0','PUBLIC');
for(const p of s.policies) {
  const roles=p.roles.replace(/[{}]/g,'').split(',').map(x=>roleNames.get(x));
  if(roles.some(x=>!x)){failures.push({kind:'policies',name:fq(p)+'.'+p.policy_name,code:'unknown_role'});continue;}
  const commands={'*':'ALL',r:'SELECT',a:'INSERT',w:'UPDATE',d:'DELETE'};
  const sql='create policy '+qi(p.policy_name)+' on '+fq(p)+' as '+(p.permissive?'permissive':'restrictive')+' for '+commands[p.command]+' to '+roles.map(r=>r==='PUBLIC'?r:qi(r)).join(',')+(p.using_expression?' using ('+p.using_expression+')':'')+(p.check_expression?' with check ('+p.check_expression+')':'')+';';
  await run('policies',fq(p)+'.'+p.policy_name,sql);
}
for(const t of s.tables) if(t.rls) await run('rls',fq(t),'alter table '+fq(t)+' enable row level security;'+(t.force_rls?' alter table '+fq(t)+' force row level security;':''));
// Restore explicit object ACLs and compare every grant to the captured ACL.
const privilegeTypes=new Set(['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN','EXECUTE']);
const roles=new Set(['PUBLIC','postgres','anon','authenticated','service_role']);
async function aclRows(acl) {
  return (await db.query("select case when grantee=0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(grantee) end as role, privilege_type as privilege, is_grantable as grantable from pg_catalog.aclexplode($1::aclitem[]) order by 1,2,3",[acl])).rows;
}
for(const [kind,objects] of [['FUNCTION',[...s.functions,...triggerDependencies.map(f=>({...f,arguments:''}))]],['TABLE',s.tables]]) {
  for(const obj of objects) {
    const signature=fq(obj)+(kind==='FUNCTION'?'('+obj.arguments+')':'');
    const expected=await aclRows(obj.acl);
    if(expected.some(g=>!roles.has(g.role)||!privilegeTypes.has(g.privilege))){failures.push({kind:'acl',name:signature,code:'unsupported_acl'});continue;}
    let sql='revoke all on '+kind+' '+signature+' from public,anon,authenticated,service_role;';
    for(const g of expected) sql+='grant '+g.privilege+' on '+kind+' '+signature+' to '+(g.role==='PUBLIC'?'public':qi(g.role))+(g.grantable?' with grant option':'')+';';
    if(!await run('acl',signature,sql))continue;
    const actual=kind==='FUNCTION'?(await db.query('select p.proacl::text as acl from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname=$1 and p.proname=$2 and pg_catalog.pg_get_function_identity_arguments(p.oid)=$3',[obj.schema,obj.name,obj.arguments])).rows[0]?.acl:
      (await db.query('select relacl::text as acl from pg_catalog.pg_class where oid=to_regclass($1)',[fq(obj)])).rows[0]?.acl;
    if(!actual || JSON.stringify(await aclRows(actual))!==JSON.stringify(expected))failures.push({kind:'acl_compare',name:signature,code:'mismatch'});
  }
}
// Verify the restored objects against the captured catalog, without invoking functions.
for(const f of [...s.functions,...triggerDependencies]) {
  const match=/\bAS\s+(\$\w*\$)([\s\S]*?)\1/i.exec(f.definition);
  const rows=(await db.query('select p.prosrc from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname=$1 and p.proname=$2',[f.schema,f.name])).rows;
  if(!match || !rows.some(r=>r.prosrc===match[2])) failures.push({kind:'function_source_compare',name:fq(f),code:'mismatch'});
  else results.function_sources_verified=(results.function_sources_verified||0)+1;
}
for(const c of s.columns) {
  const row=(await db.query('select pg_catalog.format_type(a.atttypid,a.atttypmod) as type,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated from pg_catalog.pg_attribute a where a.attrelid=to_regclass($1) and a.attname=$2 and not a.attisdropped',[fq(c),c.column_name])).rows[0];
  if(!row||row.type!==c.type||row.not_null!==c.not_null||row.identity!==(c.identity||'')||row.generated!==(c.generated||''))failures.push({kind:'column_compare',name:fq(c)+'.'+c.column_name,code:'mismatch'});
  else results.columns_verified=(results.columns_verified||0)+1;
}
for(const c of s.constraints) {
  const row=(await db.query('select pg_catalog.pg_get_constraintdef(k.oid,true) as definition from pg_catalog.pg_constraint k where k.conrelid=to_regclass($1) and k.conname=$2',[fq(c),c.constraint_name])).rows[0];
  if(!row||row.definition!==c.definition)failures.push({kind:'constraint_compare',name:fq(c)+'.'+c.constraint_name,code:'mismatch'});
  else results.constraints_verified=(results.constraints_verified||0)+1;
}
for(const c of s.columns.filter(x=>x.default_expression)) {
  const row=(await db.query('select pg_catalog.pg_get_expr(d.adbin,d.adrelid) as expression from pg_catalog.pg_attrdef d join pg_catalog.pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum where d.adrelid=to_regclass($1) and a.attname=$2',[fq(c),c.column_name])).rows[0];
  if(row?.expression!==c.default_expression)failures.push({kind:'default_compare',name:fq(c)+'.'+c.column_name,code:'mismatch'});else results.defaults_verified=(results.defaults_verified||0)+1;
}
for(const i of s.indexes) {
  const rows=(await db.query('select pg_catalog.pg_get_indexdef(i.indexrelid) as definition from pg_catalog.pg_index i where i.indrelid=to_regclass($1)',[fq(i)])).rows;
  if(!rows.some(r=>r.definition===i.definition))failures.push({kind:'index_compare',name:fq(i),code:'mismatch'});else results.indexes_verified=(results.indexes_verified||0)+1;
}
for(const p of s.policies) {
  const row=(await db.query("select polcmd as command,polpermissive as permissive,pg_catalog.pg_get_expr(polqual,polrelid) as using_expression,pg_catalog.pg_get_expr(polwithcheck,polrelid) as check_expression,array(select case when r=0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(r) end from unnest(polroles) r order by 1) as roles from pg_catalog.pg_policy where polrelid=to_regclass($1) and polname=$2",[fq(p),p.policy_name])).rows[0];
  const expectedRoles=p.roles.replace(/[{}]/g,'').split(',').map(r=>roleNames.get(r)).sort();
  if(!row||['command','permissive','using_expression','check_expression'].some(k=>row[k]!==p[k])||JSON.stringify(row.roles)!==JSON.stringify(expectedRoles))failures.push({kind:'policy_compare',name:fq(p),code:'mismatch'});else results.policies_verified=(results.policies_verified||0)+1;
}
for(const t of s.triggers) {
  const row=(await db.query('select pg_catalog.pg_get_triggerdef(oid,true) as definition from pg_catalog.pg_trigger where tgrelid=to_regclass($1) and tgname=$2',[fq(t),t.trigger_name])).rows[0];
  if(row?.definition!==t.definition)failures.push({kind:'trigger_compare',name:fq(t),code:'mismatch'});else results.triggers_verified=(results.triggers_verified||0)+1;
}
for(const t of s.tables) {
  const row=(await db.query('select relrowsecurity as rls,relforcerowsecurity as force_rls from pg_catalog.pg_class where oid=to_regclass($1)',[fq(t)])).rows[0];
  if(row?.rls!==t.rls||row?.force_rls!==t.force_rls)failures.push({kind:'rls_compare',name:fq(t),code:'mismatch'});else results.rls_verified=(results.rls_verified||0)+1;
}
const counts=(await db.query("select (select count(*)::int from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like '%fam%') as functions, (select count(*)::int from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relname like '%fam%' and c.relkind='r') as tables")).rows[0];

// Optional replay uses only an explicit, checksummed manifest and a trusted auth
// dependency snapshot. SQL executes solely in this in-memory database.
let replay;
if (process.argv.length === 7) {
  const auth = readSnapshot(process.argv[5]);
  if (!Array.isArray(auth) || auth.length !== 1 || !/^CREATE OR REPLACE FUNCTION auth\.uid\(\)/i.test(auth[0].definition))
    throw new Error('invalid_auth_dependency');
  const manifest = JSON.parse(readFileSync(process.argv[6], 'utf8'));
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > 200) throw new Error('invalid_replay_manifest');
  let previous = '';
  const migrations = manifest.map(({file, sha256}) => {
    if (!/^202612(?:02|03|17|18)\d{6}_[a-z0-9_]+\.sql$/.test(file) || file.slice(0,14) <= previous ||
        !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('invalid_replay_manifest');
    previous = file.slice(0,14);
    const sql = readFileSync(new URL('../supabase/migrations/' + file, import.meta.url));
    if (createHash('sha256').update(sql).digest('hex') !== sha256) throw new Error('migration_checksum_mismatch');
    return {file, sql:sql.toString('utf8')};
  });
  replay = {total:migrations.length, applied:0, failure:null};
  if (!failures.length) {
    await db.exec(auth[0].definition);
    await db.exec('set check_function_bodies=on');
    for (const migration of migrations) {
      try { await db.exec(migration.sql); replay.applied++; }
      catch (error) { replay.failure={file:migration.file, code:error.code || 'unknown'}; break; }
    }
  }
  if (replay.applied !== replay.total) process.exitCode = 1;
}
// Explicit opt-in runs only the named synthetic SQL assertions in memory.
let checks;
if (process.env.FAM_REPLAY_TESTS === '1') {
  if (!replay || replay.applied !== replay.total) throw new Error('replay_required');
  await db.exec("insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111')");
  checks = [];
  const tests = ['fam-staff-handoff-evidence-assert.sql','fam-staff-deadlines-assert.sql',
    'fam-verified-agent-memory-assert.sql','fam-legal-publication-archive-assert.sql',
    'fam-worker-claim-scope-assert.sql','fam-owner-qa-failure-assert.sql',
    'fam-inspector-dispatch-assert.sql','fam-qwen-qa-retry-assert.sql',
    'fam-technical-health-handoff-assert.sql','fam-worker-execution-health-assert.sql'];
  for (const name of tests) {
    const sql = readFileSync(new URL('../tests/sql/' + name, import.meta.url), 'utf8').replace(/^\\echo.*$/gm, '');
    try {
      await db.exec('begin');
      await db.exec(sql);
      checks.push({name, passed:true});
    } catch (error) {
      checks.push({name, passed:false, code:error.code || 'unknown'});
      process.exitCode = 1;
    } finally { await db.exec('rollback'); }
  }
}
const failureKinds = {};
for (const failure of failures) failureKinds[failure.kind]=(failureKinds[failure.kind]||0)+1;
const engine=(await db.query("select current_setting('server_version') as version")).rows[0].version;
console.log(JSON.stringify({scope:'partial_schema_rehearsal',engine,results,counts,failureKinds,...(replay ? {replay} : {}),...(checks ? {checks} : {})},null,2));
await db.close();
if (failures.length) process.exitCode=1;
}
main().catch(() => { console.error('schema_rehearsal_failed'); process.exitCode=1; });
