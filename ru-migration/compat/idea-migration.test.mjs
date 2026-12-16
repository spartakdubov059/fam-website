import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mapLegacyIdeas} from './idea-migration.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ideaId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const imageKey=`${user}/idea_cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`;
const profile=[{user_id:user,school_id:'lyceum_3'}];
const row=(overrides={})=>({id:ideaId,user_id:user,school_id:'lyceum_3',text:'Synthetic idea',
  ai_status:'approved',ai_summary:'Synthetic summary',ai_reason:null,admin_status:'new',
  created_at:'2026-11-27T08:59:58.123456Z',image_paths:[],...overrides});

test('maps full synthetic idea content and exact image-key digest without allowing live import',()=>{
  const mapped=mapLegacyIdeas([row({image_paths:[imageKey]})],{profiles:profile});
  assert.equal(mapped.ok,true);assert.equal(mapped.live_import_authorized,false);
  assert.deepEqual(mapped.ideas[0],{id:ideaId,user_id:user,school_id:'lyceum_3',text:'Synthetic idea',
    image_status:'none',ai_status:'pending',ai_summary:'Synthetic summary',ai_reason:'',admin_status:'new',
    created_at:'2026-11-27T08:59:58.123456Z'});
  assert.deepEqual(mapped.image_manifest[0].source_key_sha256s,
    [createHash('sha256').update(imageKey).digest('hex')]);
});

test('does not re-enable a rejected idea when its image requires a fresh review',()=>{
  const mapped=mapLegacyIdeas([row({ai_status:'rejected',image_paths:[imageKey]})],{profiles:profile});
  assert.equal(mapped.ok,true);assert.equal(mapped.ideas[0].ai_status,'rejected');
});

test('preserves approved state for ideas without photos',()=>{
  const mapped=mapLegacyIdeas([row()],{profiles:profile});
  assert.equal(mapped.ok,true);assert.equal(mapped.ideas[0].ai_status,'approved');
  assert.deepEqual(mapped.image_manifest[0].source_key_sha256s,[]);
});

test('fails closed on broken identity, school, status, image path, and duplicate references',()=>{
  for(const bad of [
    {user_id:'forged'},
    {school_id:'other-school'},
    {ai_status:'unknown'},
    {image_paths:[`${user}/../private.jpg`]},
    {admin_status:'unknown'},
  ])assert.equal(mapLegacyIdeas([row(bad)],{profiles:profile}).ok,false);
  assert.equal(mapLegacyIdeas([row(),row()],{profiles:profile}).code,'INVALID_IDEA_ROW');
});

test('synthetic YDB rehearsal connects the source exporter to content and image import',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-idea-image-import.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import {exportLegacyIdeas} from './idea-source-export.mjs'"));
  assert.ok(integration.includes('await exportLegacyIdeas('));
  assert.ok(integration.includes('importer.importBatch(plan.content,plan.media)'));
  assert.ok(workflow.includes('integration-synthetic-idea-image-import.mjs'));
});

test('an empty verified idea source yields an empty content plan',()=>{
  const result=mapLegacyIdeas([],{profiles:[]});
  assert.equal(result.ok,true);
  assert.deepEqual(result.ideas,[]);
  assert.deepEqual(result.image_manifest,[]);
  assert.equal(result.live_import_authorized,false);
});
