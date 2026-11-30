import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stageSyntheticObjects} from './synthetic-object-staging.mjs';

test('stages synthetic files exclusively and removes the partial directory after interruption',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fam-ru-staging-test-'));
 try{
  const objects=[{object_key:'synthetic-one',bytes:Buffer.from('synthetic:one')},{object_key:'synthetic-two',bytes:Buffer.from('synthetic:two')}];
  let calls=0;
  await assert.rejects(()=>stageSyntheticObjects(objects,{root,writeObject:async(...args)=>{
   if(++calls===2)throw Error('synthetic extraction interruption');
   return writeFile(...args);
  }}),/synthetic extraction interruption/);
  assert.deepEqual(await readdir(root),[]);
  const dir=await stageSyntheticObjects(objects,{root});
  try{
   assert.deepEqual((await readdir(dir)).sort(),['synthetic-one','synthetic-two']);
   assert.deepEqual(await readFile(join(dir,'synthetic-one')),objects[0].bytes);
  }finally{await rm(dir,{recursive:true,force:true});}
 }finally{await rm(root,{recursive:true,force:true});}
});

test('rejects unsafe object names before writing and cleans the staging directory',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fam-ru-staging-invalid-'));
 try{
  await assert.rejects(()=>stageSyntheticObjects([{object_key:'../outside',bytes:Buffer.from('x')}],{root}),/INVALID_SYNTHETIC_OBJECT/);
  assert.deepEqual(await readdir(root),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('validates entire archive before writing any file',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fam-ru-staging-prevalidate-'));
 try{
  const valid={object_key:'synthetic-one',bytes:Buffer.from('synthetic:one')};
  let calls=0;
  for(const objects of [[valid,valid],[valid,{object_key:'synthetic-two',bytes:Buffer.from('not a synthetic marker')}],[valid,{object_key:'synthetic-two',bytes:Buffer.alloc(65537)}]]){
   await assert.rejects(()=>stageSyntheticObjects(objects,{root,writeObject:async()=>{calls++;}}),/INVALID_SYNTHETIC_OBJECT/);
   assert.deepEqual(await readdir(root),[]);
  }
  assert.equal(calls,0);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('refuses corrupt bytes, unexpected entries and missing writes and cleans up',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fam-ru-staging-readback-'));
 const objects=[{object_key:'synthetic-one',bytes:Buffer.from('synthetic:one')}];
 try{
  for(const writer of [
   async(path,bytes,options)=>writeFile(path,Buffer.from('synthetic:two'),options),
   async()=>{},
   async(path,bytes,options)=>{await writeFile(path,bytes,options);await writeFile(path+'-extra',bytes,options);}
  ]){
   await assert.rejects(()=>stageSyntheticObjects(objects,{root,writeObject:writer}),/SYNTHETIC_STAGING_/);
   assert.deepEqual(await readdir(root),[]);
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
test('asynchronous writer cannot change the captured input bytes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'fam-ru-staging-captured-'));
 const objects=[{object_key:'synthetic-one',bytes:Buffer.from('synthetic:one')},{object_key:'synthetic-two',bytes:Buffer.from('synthetic:two')}];
 try{
  const dir=await stageSyntheticObjects(objects,{root,writeObject:async(path,bytes,options)=>{
   objects[1].bytes.fill(0);
   return writeFile(path,bytes,options);
  }});
  assert.equal((await readFile(join(dir,'synthetic-two'))).toString(),'synthetic:two');
 }finally{await rm(root,{recursive:true,force:true});}
});
