import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPostgresIdeaSnapshotReader, exportLegacyIdeas } from './idea-source-export.mjs';

const user='12345678-1234-4234-8234-123456789abc';
const school='school-synthetic-a';
const image=`${user}/idea_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const profile=[{user_id:user,school_id:school}];
const row=(id,overrides={})=>({id,user_id:user,school_id:school,text:'Идея для синтетической проверки',ai_status:'approved',
  ai_summary:'Краткая синтетическая сводка',ai_reason:null,admin_status:'new',created_at:'2026-12-01T10:00:00Z',image_paths:[],...overrides});

function source(rows,{mutateOnSecond=false,failRead=false}={}) {
  let count=0,current=null;
  const calls=[],log=[];
  const pool={calls,log,async connect(){
    return {async query(sql,params=[]){
      log.push(sql);
      if(sql.startsWith('BEGIN TRANSACTION')){
        count++;current=structuredClone(rows);
        if(mutateOnSecond&&count===2)current[0].text='Изменено между снимками';
        return {rows:[]};
      }
      if(sql==='COMMIT'||sql==='ROLLBACK'){current=null;return {rows:[]};}
      calls.push({sql,params});
      if(failRead)throw Error('synthetic read failure');
      assert.ok(current,'idea rows are read within one snapshot');
      const [after,limit]=params;
      return {rows:current.filter(item=>after===null||item.id>after).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
    },release(){log.push('RELEASE');}};
  }};
  pool.reader=createPostgresIdeaSnapshotReader(pool);
  return pool;
}

test('reads bounded public idea pages in one read-only repeatable-read transaction',async()=>{
  const rows=[row('12345678-1234-4234-8234-123456789001'),row('12345678-1234-4234-8234-123456789002')];
  const client=source(rows);
  const snapshot=await client.reader.readSnapshot({pageSize:1,maxRows:5});
  assert.equal(snapshot.ok,true);
  assert.equal(snapshot.ideas.length,2);
  assert.match(snapshot.ideasDigest,/^[a-f0-9]{64}$/);
  assert.equal(client.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(client.calls.every(call=>call.sql.includes('FROM public.ideas')));
  assert.equal(client.calls.length,3,'two bounded pages and one terminator');
  assert.deepEqual(client.calls[0].params,[null,1]);
  assert.equal(client.log.at(-2),'COMMIT');
  assert.equal(client.log.at(-1),'RELEASE');
});

test('fails closed and releases source connection after a read error',async()=>{
  const client=source([row('12345678-1234-4234-8234-123456789001')],{failRead:true});
  assert.equal((await client.reader.readSnapshot()).code,'IDEA_SOURCE_READ_FAILED');
  assert.deepEqual(client.log.slice(-2),['ROLLBACK','RELEASE']);
});

test('refuses ideas that change between the two export snapshots',async()=>{
  const client=source([row('12345678-1234-4234-8234-123456789001')],{mutateOnSecond:true});
  assert.equal((await exportLegacyIdeas({snapshotReader:client.reader,profiles:profile})).code,
    'IDEA_SOURCE_CHANGED_DURING_EXPORT');
});

test('rejects changed idea rows when the reader keeps stale digests',async()=>{
  const original=source([row('12345678-1234-4234-8234-123456789001')]).reader;
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,ideas:snapshot.ideas.map(idea=>({...idea,text:'Подменённый текст'}))};
  }};
  assert.equal((await exportLegacyIdeas({snapshotReader,profiles:profile})).code,'INVALID_IDEA_SOURCE_SNAPSHOT');
});

test('exports media-free idea content with exact provenance and no live-import authority',async()=>{
  const client=source([row('12345678-1234-4234-8234-123456789001')]);
  const result=await exportLegacyIdeas({snapshotReader:client.reader,profiles:profile});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.source_table,'public.ideas');
  assert.equal(result.row_count,1);
  assert.match(result.source_digest,/^[a-f0-9]{64}$/);
  assert.equal(result.content.ideas[0].text,'Идея для синтетической проверки');
  assert.deepEqual(result.media.idea_images,[]);
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.content.live_import_authorized,false);
});

test('copies attached idea images only to verified private pending media',async()=>{
  const bytes=Buffer.from('synthetic idea image');
  const target=`pending/${user}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const objects=new Map();
  const mediaStore={
    async put({userId,bytes:input,sourceSha256}){
      objects.set(target,Buffer.from(input));
      return {key:target,contentType:'image/webp',bytes:input.length,
        sha256:createHash('sha256').update(input).digest('hex'),sourceSha256,created:true};
    },
    async get(key){return Buffer.from(objects.get(key));},async delete(key){objects.delete(key);},
  };
  const sourceRow=row('12345678-1234-4234-8234-123456789001',{image_paths:[image]});
  const plainRow=row('12345678-1234-4234-8234-123456789002');
  const result=await exportLegacyIdeas({snapshotReader:source([sourceRow,plainRow]).reader,profiles:profile,mediaStore,
    readSourceObject:async({bucket,key,userId})=>{
      assert.deepEqual({bucket,key,userId},{bucket:'idea-images',key:image,userId:user});
      return {bytes,contentType:'image/jpeg'};
    }});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.content.ideas[0].ai_status,'pending','photos require fresh RU review');
  assert.equal(result.media.idea_images[0].object_key,target);
  assert.equal(result.content.ideas[1].ai_status,'approved','media-free idea state is preserved in a mixed batch');
  assert.equal(result.media.idea_images.length,1);
  assert.equal(result.media.idea_review_states[0].image_status,'pending');
  assert.equal(result.media.live_import_authorized,false);
  assert.equal(objects.size,1);
});

test('requires a media reconciliation adapter when source ideas have images',async()=>{
  const result=await exportLegacyIdeas({snapshotReader:source([row('12345678-1234-4234-8234-123456789001',
    {image_paths:[image]})]).reader,profiles:profile});
  assert.equal(result.code,'IDEA_MEDIA_RECONCILIATION_REQUIRED');
});
