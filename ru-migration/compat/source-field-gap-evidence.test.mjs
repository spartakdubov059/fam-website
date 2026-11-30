import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const manifest=JSON.parse(readFileSync(new URL('./source-field-gap-evidence.json',import.meta.url),'utf8'));
const root=new URL('../../',import.meta.url);
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
test('reviewed DDL evidence is pinned to exact file bytes; drift requires a new review',()=>{
 for(const [path,expected] of Object.entries(manifest.files)){
  assert.match(path,/^(?:supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql|ru-migration\/app\/backend\/schema\/\d{2}_[a-z0-9_]+\.yql)$/i);
  assert.match(expected,/^[a-f0-9]{40}$/);
  assert.equal(blob(readFileSync(new URL(path,root))),expected,'schema evidence changed: '+path);
 }
});
test('field-gap register preserves unresolved status and cannot approve import',()=>{
 assert.equal(manifest.scope,'FAM_RU');
 assert.equal(manifest.status,'pending_human_review');
 assert.equal(manifest.live_import_authorized,false);
 assert.equal(manifest.source_catalog_complete,false);
 assert.match(manifest.baseline_revision,/^[a-f0-9]{40}$/);
 assert.equal(manifest.gaps.length,12);
 assert.equal(new Set(manifest.gaps.map(g=>g.id)).size,manifest.gaps.length);
 for(const gap of manifest.gaps){
  assert.equal(gap.status,'unresolved');
  assert.ok(gap.evidence_files.some(p=>p.startsWith('supabase/')));
  assert.ok(gap.evidence_files.some(p=>p.startsWith('ru-migration/')));
  assert.ok(gap.evidence_files.every(p=>Object.hasOwn(manifest.files,p)));
  assert.ok(gap.required_review.length>30);
 }
});
