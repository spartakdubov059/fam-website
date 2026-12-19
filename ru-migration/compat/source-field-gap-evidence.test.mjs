import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const manifest=JSON.parse(readFileSync(new URL('./source-field-gap-evidence.json',import.meta.url),'utf8'));
const root=new URL('../../',import.meta.url);
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
test('reviewed DDL evidence is pinned to exact file bytes; drift requires a new review',()=>{
 for(const [path,expected] of Object.entries(manifest.files)){
  assert.match(path,/^(?:supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql|ru-migration\/app\/backend\/schema\/\d{2}_[a-z0-9_]+\.yql|ru-migration\/LIVE_SOURCE_SCHEMA_SNAPSHOT_\d{4}-\d{2}-\d{2}\.md)$/i);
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
 assert.equal(manifest.gaps.length,9);
 assert.equal(new Set(manifest.gaps.map(g=>g.id)).size,manifest.gaps.length);
 for(const gap of manifest.gaps){
  assert.equal(gap.status,'unresolved');
  assert.ok(gap.evidence_files.some(p=>p.startsWith('supabase/')||p==='ru-migration/LIVE_SOURCE_SCHEMA_SNAPSHOT_2026-12-11.md'));
  assert.ok(gap.evidence_files.some(p=>p.startsWith('ru-migration/')));
  assert.ok(gap.evidence_files.every(p=>Object.hasOwn(manifest.files,p)));
  assert.ok(gap.required_review.length>30);
 }
 assert.equal(manifest.verified_technical_gaps.length,4);
 for(const gap of manifest.verified_technical_gaps){
  assert.equal(gap.status,'verified_in_disposable_ydb_ci');
  assert.match(gap.verified_commit,/^[a-f0-9]{40}$/);
  assert.equal(gap.verified_commit,'fad914cfa69f73825b6be5298ebe4b2eefde7025');
  assert.equal(gap.verification_run,'https://github.com/spartakdubov059/fam-website/actions/runs/46769772865');
  assert.ok(gap.evidence_files.every(p=>Object.hasOwn(manifest.files,p)));
 }
 const voteScope=manifest.verified_technical_gaps.find(gap=>gap.id==='poll_vote_scope');
 assert.ok(voteScope);
 assert.match(voteScope.scope_note,/does not prove account activity/);
 assert.match(voteScope.scope_note,/No real rows or final production catalog were inspected/);
});
