import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compareSourceSchemaShape,inspectSourceSchemaShape} from './source-schema-shape.mjs';

const expected={ 'public.example':{rls:true,primary_key:['id'],columns:{id:'uuid',name:'text'},
  foreign_keys:[['id','auth.users','id']]} };
const metadata=()=>({
  tables:[{schema_name:'public',table_name:'example',rls:true}],
  columns:[{schema_name:'public',table_name:'example',column_name:'id',data_type:'uuid'},
    {schema_name:'public',table_name:'example',column_name:'name',data_type:'text'}],
  primaryKeys:[{schema_name:'public',table_name:'example',column_name:'id'}],
  foreignKeys:[{schema_name:'public',table_name:'example',column_name:'id',target_schema:'auth',target_table:'users',target_column:'id'}],
});
test('structural comparison rejects changed columns, RLS, keys and missing tables',()=>{
  assert.equal(compareSourceSchemaShape(metadata(),expected).ok,true);
  for(const [property,change] of [
    ['columns',m=>{m.columns[1].data_type='integer';}],
    ['rls',m=>{m.tables[0].rls=false;}],
    ['primary_key',m=>{m.primaryKeys=[];}],
    ['foreign_keys',m=>{m.foreignKeys=[];}],
    ['missing_table',m=>{m.tables=[];m.columns=[];m.primaryKeys=[];m.foreignKeys=[];}],
  ]){
    const m=metadata();change(m);
    const result=compareSourceSchemaShape(m,expected);
    assert.equal(result.ok,false);assert.ok(result.differences.some(d=>d.property===property));
    assert.equal(result.live_import_authorized,false);
  }
  const duplicate=metadata();duplicate.columns.push(duplicate.columns[0]);
  assert.throws(()=>compareSourceSchemaShape(duplicate,expected));
});
test('baseline covers the recorded 32 source tables',()=>{
  const baseline=JSON.parse(readFileSync(new URL('./source-schema-baseline-2026-12-03.json',import.meta.url)));
  assert.equal(Object.keys(baseline).length,32);
});
test('read failures do not authorize export and release the transaction',async()=>{
  let released=false,rolledBack=false;
  const pool={async connect(){return {async query(sql){
    if(sql==='ROLLBACK'){rolledBack=true;return {};}
    if(sql.startsWith('SELECT'))throw Error('unavailable');
    return {};
  },release(){released=true;}};}};
  assert.equal((await inspectSourceSchemaShape(pool)).code,'SOURCE_SCHEMA_SHAPE_READ_FAILED');
  assert.equal(rolledBack,true);assert.equal(released,true);
});
