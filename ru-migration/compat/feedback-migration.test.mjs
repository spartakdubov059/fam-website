import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacyFeedback} from './feedback-migration.mjs';
import {createFeedbackYdbImporter} from './feedback-ydb-import.mjs';

const listing='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const feedback='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const fixture=()=>({rows:[{id:feedback,event_id:listing,user_id:user,stars:5,text:'Synthetic feedback',created_at:'2026-11-20T10:00:00.123456Z'}],
  profiles:[{user_id:user}],listings:[{id:listing}]});

test('feedback mapper preserves source ID, author linkage, text, rating and microsecond timestamp',()=>{
  const x=fixture();
  assert.deepEqual(mapLegacyFeedback(x.rows,{profiles:x.profiles,listings:x.listings}),{
    ok:true,code:'FEEDBACK_MAPPING_READY',rows:x.rows,live_import_authorized:false,
  });
});

test('feedback mapper preserves nullable legacy text and timestamp without inventing values',()=>{
  const x=fixture();x.rows[0].text=null;x.rows[0].created_at=null;
  const mapped=mapLegacyFeedback(x.rows,{profiles:x.profiles,listings:x.listings});
  assert.equal(mapped.ok,true);assert.equal(mapped.rows[0].text,null);assert.equal(mapped.rows[0].created_at,null);
});

for(const [name,mutate,code] of [
  ['unknown author',x=>{x.rows[0].user_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd';},'UNKNOWN_FEEDBACK_USER'],
  ['unknown listing',x=>{x.rows[0].event_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd';},'UNKNOWN_FEEDBACK_LISTING'],
  ['non-integer rating',x=>{x.rows[0].stars=4.5;},'INVALID_FEEDBACK_ROW'],
  ['duplicate feedback ID',x=>x.rows.push({...x.rows[0]}),'DUPLICATE_FEEDBACK_ID'],
  ['unknown source field',x=>{x.rows[0].email='private@example.test';},'INVALID_FEEDBACK_ROW'],
])test(`feedback mapper rejects ${name}`,()=>{
  const x=fixture();mutate(x);
  assert.equal(mapLegacyFeedback(x.rows,{profiles:x.profiles,listings:x.listings}).code,code);
});

test('feedback importer is transactional, idempotent and keeps author identity private to backend',async()=>{
  const x=fixture(),mapped=mapLegacyFeedback(x.rows,{profiles:x.profiles,listings:x.listings});
  const state=new Map(),calls=[];
  const rows=value=>[[value]];
  const query=async(strings,...values)=>{
    const sql=strings.join('?');calls.push(sql);
    if(sql.includes('FROM fam_user_profiles'))return rows({user_id:values[0]});
    if(sql.includes('FROM fam_listings'))return rows({id:values[0]});
    if(sql.includes('FROM fam_feedbacks')&&sql.includes('WHERE id =')){
      if(sql.trim().startsWith('SELECT text')){const current=state.get(values.at(-1));return current?[[{exact_text:sql.includes('text IS NULL')?current.text===null:current.text===values[0]}]]:[[]];}
      if(sql.includes('exact_event')){
        const current=state.get(values.at(-1));
        if(!current)return [[]];
        return [[{exact_event:current.event_id===values[0],exact_user:current.user_id===values[1],exact_stars:current.stars===values[2],
          exact_text:sql.includes('text IS NULL')?current.text===null:current.text===values[3],
          exact_created:sql.includes('created_at IS NULL')?current.created_at===null:current.created_at===values.at(-2)}]];
      }
      const current=state.get(values[0]);
      return current?[[{id:current.id}]]:[[]];
    }
    if(sql.includes('INSERT INTO fam_feedbacks')){
      state.set(values[0],{id:values[0],event_id:values[1],user_id:values[2],stars:values[3],text:values[4],created_at:values[5]});
      return [[{}]];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  query.begin=async fn=>{
    const before=new Map(state);
    try{return await fn(query);}catch(error){state.clear();for(const [key,value]of before)state.set(key,value);throw error;}
  };
  const importer=createFeedbackYdbImporter(query);
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'FEEDBACK_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'FEEDBACK_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
  assert.equal(state.get(feedback).user_id,user);
  assert.ok(calls.every(sql=>!sql.includes('SELECT *')));
});

test('feedback schema stores author linkage for server mediation and requires no public grants',()=>{
  const schema=readFileSync(new URL('../app/backend/schema/46_feedbacks.yql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.match(schema,/user_id Utf8 NOT NULL/);assert.match(schema,/text Utf8\?/);assert.match(schema,/created_at Timestamp\?/);
  assert.doesNotMatch(schema.split('\n').filter(line=>!line.trim().startsWith('--')).join('\n'),/GRANT|PUBLIC|ANONYMOUS/i);
  assert.match(workflow,/schema\/46_feedbacks\.yql/);assert.match(workflow,/integration-synthetic-feedback-import\.mjs/);
});

test('synthetic YDB rehearsal connects the source snapshot and row-review gate to the importer',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-feedback-import.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import {exportLegacyFeedback,legacyFeedbackReviewDigest} from './feedback-source-export.mjs'"));
  assert.ok(integration.includes('await exportRows('));
  assert.ok(integration.includes('importer.importBatch(mapped)'));
  assert.ok(workflow.includes('integration-synthetic-feedback-import.mjs'));
});
