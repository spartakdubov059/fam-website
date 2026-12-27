import test from 'node:test';
import assert from 'node:assert/strict';
import { exportCoordinatedSources } from './coordinated-source-exports.mjs';

const pool={async connect(){return {async query(sql){return {rows:[{snapshot_id:'00000003-0000001B-1'}]};},release(){}};}};
const job=table=>({tables:[table],async export(){return {ok:true,source_table:table,snapshot_digest:'a'.repeat(64),live_import_authorized:false};}});
test('requires complete non-overlapping declared source coverage before connecting',async()=>{
  const badPool={connect(){throw Error('must not connect');}};
  assert.equal((await exportCoordinatedSources({pool:badPool,requiredTables:['public.favorites','public.messages'],
    jobs:[job('public.favorites')]})).code,'COORDINATED_EXPORT_SCOPE_MISMATCH');
  assert.equal((await exportCoordinatedSources({pool:badPool,requiredTables:['public.favorites'],
    jobs:[job('public.favorites'),job('public.favorites')]})).code,'COORDINATED_EXPORT_SCOPE_MISMATCH');
});
test('returns no partial data when a later exporter fails or has invalid evidence',async()=>{
  const result=await exportCoordinatedSources({pool,requiredTables:['public.favorites','public.messages'],
    jobs:[job('public.favorites'),{tables:['public.messages'],async export(){return {ok:false};}}]});
  assert.equal(result.ok,false); assert.equal(result.exports,undefined);
  const mismatch=await exportCoordinatedSources({pool,requiredTables:['public.favorites'],
    jobs:[{tables:['public.favorites'],async export(){return {ok:true,source_table:'public.other',live_import_authorized:false};}}]});
  assert.equal(mismatch.code,'COORDINATED_SOURCE_EVIDENCE_MISMATCH');
});
test('returns deterministic evidence without granting import permission',async()=>{
  const run=()=>exportCoordinatedSources({pool,requiredTables:['public.favorites'],jobs:[job('public.favorites')]});
  const first=await run(),second=await run();
  assert.equal(first.ok,true); assert.equal(first.live_import_authorized,false);
  assert.equal(first.manifest_digest,second.manifest_digest);
});

test('rejects undeclared or repeated source tables in exporter evidence',async()=>{
  for(const source_tables of [['public.favorites','private.other'],['public.favorites','public.favorites']]){
    const result=await exportCoordinatedSources({pool,requiredTables:['public.favorites'],
      jobs:[{tables:['public.favorites'],async export(){return {ok:true,source_tables,
        snapshot_digest:'a'.repeat(64),live_import_authorized:false};}}]});
    assert.equal(result.code,'COORDINATED_SOURCE_EVIDENCE_MISMATCH');
    assert.equal(result.exports,undefined);
  }
});

test('allows explicitly declared relationship references without claiming a second export',async()=>{
  const result=await exportCoordinatedSources({pool,requiredTables:['public.favorites','public.profiles'],
    jobs:[{tables:['public.favorites'],references:['public.profiles'],async export(){
      return {ok:true,source_tables:['public.favorites','public.profiles'],
        snapshot_digest:'a'.repeat(64),live_import_authorized:false};
    }},job('public.profiles')]});
  assert.equal(result.ok,true);
  assert.deepEqual(result.evidence[0].tables,['public.favorites']);
});

test('rejects references outside the reviewed catalog before connecting',async()=>{
  const badPool={connect(){throw Error('must not connect');}};
  const result=await exportCoordinatedSources({pool:badPool,requiredTables:['public.favorites'],
    jobs:[{...job('public.favorites'),references:['private.unreviewed']}]});
  assert.equal(result.code,'COORDINATED_EXPORT_REFERENCE_OUTSIDE_SCOPE');
});

test('a failed source shape preflight prevents every exporter from running',async()=>{
  let called=false;
  const result=await exportCoordinatedSources({pool,requiredTables:['public.favorites'],
    validateScope:async()=>({ok:false,code:'SOURCE_SCHEMA_SHAPE_REVIEW_REQUIRED',
      differences:[{table:'public.favorites',property:'columns'}]}),
    jobs:[{tables:['public.favorites'],async export(){called=true;return {};}}]});
  assert.equal(called,false);assert.equal(result.reason,'SOURCE_SCHEMA_SHAPE_REVIEW_REQUIRED');
  assert.equal(result.exports,undefined);assert.equal(result.live_import_authorized,false);
});

test('reports only valid relation names when catalog reconciliation blocks export',async()=>{
  let called=false;
  const run=scope=>exportCoordinatedSources({pool,requiredTables:['public.favorites'],
    validateScope:async()=>scope,jobs:[{tables:['public.favorites'],async export(){called=true;return {};}}]});
  const result=await run({ok:false,code:'SOURCE_CATALOG_REVIEW_REQUIRED',
    missing:['auth.users','public.favorites'],unexpected:['private.extra']});
  assert.equal(result.reason,'SOURCE_CATALOG_REVIEW_REQUIRED');
  assert.deepEqual(result.missing,['auth.users','public.favorites']);
  assert.deepEqual(result.unexpected,['private.extra']);
  assert.equal(result.live_import_authorized,false);
  const invalid=await run({ok:false,code:'secret text',missing:['public.favorites; SELECT secret'],unexpected:['private.extra']});
  assert.equal(invalid.reason,'SOURCE_SCOPE_UNVERIFIED');
  assert.equal(invalid.missing,undefined);
  assert.equal(called,false);
});

test('failed exporters identify the source without returning partial data',async()=>{
  const result=await exportCoordinatedSources({pool,requiredTables:['public.favorites','public.messages'],
    jobs:[job('public.favorites'),{tables:['public.messages'],async export(){return {ok:false,code:'MESSAGE_REVIEW_REQUIRED'};}}]});
  assert.equal(result.code,'COORDINATED_SOURCE_EXPORT_FAILED');
  assert.deepEqual(result.tables,['public.messages']);
  assert.equal(result.reason,'MESSAGE_REVIEW_REQUIRED');
  assert.equal(result.exports,undefined);
});

test('manifest binds the reviewed scope digest',async()=>{
  const run=digest=>exportCoordinatedSources({pool,requiredTables:['public.favorites'],
    jobs:[job('public.favorites')],validateScope:async()=>({ok:true,digest})});
  const first=await run('b'.repeat(64)),second=await run('c'.repeat(64));
  assert.equal(first.scope_digest,'b'.repeat(64));
  assert.notEqual(first.manifest_digest,second.manifest_digest);
  assert.match(first.evidence[0].payload_digest,/^[a-f0-9]{64}$/);
});
