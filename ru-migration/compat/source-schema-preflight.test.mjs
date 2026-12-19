import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectSourceSchemaPrerequisites,readLocalSourceInventory} from './source-schema-preflight.mjs';
const a='20261108000000_first.sql',b='20261108000001_second.sql';

test('lexical preflight identifies visible creation order and missing definitions',()=>{
 const r=inspectSourceSchemaPrerequisites([
  {name:b,sql:'CREATE TABLE public.later (id uuid); CREATE TABLE public.new_table (id uuid REFERENCES public.later(id));'},
  {name:a,sql:'ALTER TABLE public.later ENABLE ROW LEVEL SECURITY; CREATE POLICY "read rows" ON public.missing USING (true);'},
 ]);
 assert.deepEqual(r.prerequisites.map(p=>[p.table,p.finding]),[['later','used_before_visible_create'],['missing','no_visible_create']]);
 assert.equal(r.source_catalog_complete,false);
 assert.equal(r.live_import_authorized,false);
});
test('comments, quoted strings, and procedural bodies cannot manufacture base declarations',()=>{
 const sql="-- CREATE TABLE public.missing (id uuid);\n/* nested /* CREATE TABLE public.missing(id uuid); */ */\nSELECT 'CREATE TABLE public.missing(id uuid)';\nDO $f$ BEGIN EXECUTE 'CREATE TABLE public.missing(id uuid)'; END $f$;\nALTER TABLE public.missing ENABLE ROW LEVEL SECURITY;";
 const r=inspectSourceSchemaPrerequisites([{name:a,sql}]);
 assert.equal(r.visible_public_create_count,0);
 assert.equal(r.prerequisites[0].table,'missing');
 assert.equal(r.prerequisites[0].first_use.line,5);
});
test('duplicate filenames, invalid input, and unterminated quotes fail without a completeness claim',()=>{
 for(const input of [[],[{name:'bad.sql',sql:''}],[{name:a,sql:''},{name:a,sql:''}],[{name:a,sql:"SELECT 'unfinished"}],[{name:a,sql:'/* unfinished'}]])assert.throws(()=>inspectSourceSchemaPrerequisites(input));
});
test('real local SQL archive exposes base prerequisites, never claims catalog completeness',()=>{
 const files=readLocalSourceInventory();
 const r=inspectSourceSchemaPrerequisites(files);
 assert.ok(files.length>=90);
 for(const table of ['profiles','listings','messages','ideas','event_registrations']){
  assert.ok(r.prerequisites.some(p=>p.table===table),'expected unresolved lexical prerequisite: '+table);
 }
 assert.equal(r.source_catalog_complete,false);
 assert.equal(r.live_import_authorized,false);
});
