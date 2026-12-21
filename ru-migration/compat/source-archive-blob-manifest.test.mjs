import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const manifest=JSON.parse(readFileSync(new URL('./source-archive-blob-manifest.json',import.meta.url),'utf8'));
const root=new URL('../../',import.meta.url);
const filePattern=/^\d{14}_[A-Za-z0-9_-]+\.sql$/;
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');

test('offline archive exactly matches pinned source Git tree, including byte lengths',()=>{
 assert.equal(manifest.version,1);
 assert.match(manifest.source_revision,/^[a-f0-9]{40}$/);
 assert.equal(manifest.source_tree_truncated,false);
 assert.equal(manifest.source_catalog_complete,false);
 assert.equal(manifest.live_import_authorized,false);
 assert.equal(manifest.source_path,'supabase/migrations/');
 assert.equal(manifest.files.length,90);
 const expected=new Map();
 for(const entry of manifest.files){
  assert.match(entry.name,filePattern);assert.match(entry.git_blob_sha1,/^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(entry.bytes)&&entry.bytes>0);
  assert.ok(!expected.has(entry.name));expected.set(entry.name,entry);
 }
 const actual=new Set();
 for(const directory of ['supabase/migrations/','ru-migration/source-reference/supabase-migrations/']){
  const url=new URL(directory,root);
  for(const entry of readdirSync(url,{withFileTypes:true})){
   if(!entry.name.endsWith('.sql'))continue;
   assert.ok(entry.isFile()&&filePattern.test(entry.name),'invalid archive entry');
   assert.ok(!actual.has(entry.name),'duplicate local source: '+entry.name);
   actual.add(entry.name);
   const item=expected.get(entry.name);assert.ok(item,'unexpected SQL archive file: '+entry.name);
   const bytes=readFileSync(new URL(entry.name,url));
   assert.equal(bytes.length,item.bytes,'archive length drift: '+entry.name);
   assert.equal(blob(bytes),item.git_blob_sha1,'archive blob drift: '+entry.name);
  }
 }
 assert.deepEqual([...actual].sort(),[...expected.keys()].sort());
});
