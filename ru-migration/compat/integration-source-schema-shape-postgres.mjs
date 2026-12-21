import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {inspectSourceSchemaShape} from './source-schema-shape.mjs';
import {withCoordinatedSourceSnapshot} from './coordinated-source-snapshot.mjs';

if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_shape_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...base,database:'synthetic_famru'});
const pool=new pg.Pool({...base,database,max:4});
const baseline=JSON.parse(readFileSync(new URL('./source-schema-baseline-2026-12-03.json',import.meta.url)));
const ident=s=>{if(!/^[a-z][a-z0-9_]*$/.test(s))throw Error('invalid fixture identifier');return '"'+s+'"';};
const relation=s=>s.split('.').map(ident).join('.');
const types=new Set(['uuid','text','timestamp with time zone','boolean','integer','date','time without time zone','ARRAY','jsonb','smallint','bigint']);
try{
  await control.query('CREATE DATABASE '+ident(database));
  await pool.query('CREATE SCHEMA private; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);');
  for(const [name,table] of Object.entries(baseline)){
    const columns=Object.entries(table.columns).map(([field,type])=>{
      if(!types.has(type))throw Error('invalid fixture type');
      return ident(field)+' '+(type==='ARRAY'?'text[]':type);
    });
    columns.push('PRIMARY KEY ('+table.primary_key.map(ident).join(',')+')');
    await pool.query('CREATE TABLE '+relation(name)+' ('+columns.join(',')+');');
    if(table.rls)await pool.query('ALTER TABLE '+relation(name)+' ENABLE ROW LEVEL SECURITY');
  }
  for(const [name,table] of Object.entries(baseline))for(const [field,target,column] of table.foreign_keys){
    await pool.query('ALTER TABLE '+relation(name)+' ADD FOREIGN KEY ('+ident(field)+') REFERENCES '+relation(target)+' ('+ident(column)+')');
  }
  await withCoordinatedSourceSnapshot(pool,async scoped=>{
    const matched=await inspectSourceSchemaShape(scoped);
    assert.equal(matched.ok,true,JSON.stringify(matched));assert.equal(matched.table_count,32);
    await pool.query('ALTER TABLE public.schools ADD COLUMN unexpected text');
    assert.equal((await inspectSourceSchemaShape(scoped)).ok,true,'snapshot remains consistent');
  });
  const drift=await inspectSourceSchemaShape(pool);
  assert.ok(drift.differences?.some(d=>d.table==='public.schools'&&d.property==='columns'),JSON.stringify(drift));
  await pool.query('ALTER TABLE public.schools DROP COLUMN unexpected; ALTER TABLE public.schools DISABLE ROW LEVEL SECURITY');
  assert.ok((await inspectSourceSchemaShape(pool)).differences?.some(d=>d.table==='public.schools'&&d.property==='rls'));
  await pool.query('ALTER TABLE public.message_limits DROP CONSTRAINT message_limits_pkey');
  assert.ok((await inspectSourceSchemaShape(pool)).differences?.some(d=>d.table==='public.message_limits'&&d.property==='primary_key'));
  await pool.query('ALTER TABLE public.message_limits DROP CONSTRAINT message_limits_user_id_fkey');
  assert.ok((await inspectSourceSchemaShape(pool)).differences?.some(d=>d.table==='public.message_limits'&&d.property==='foreign_keys'));
  console.log('POSTGRES_SOURCE_SCHEMA_SHAPE_PASS: 32 tables, keys, RLS and snapshot-bound drift');
}finally{await pool.end();await control.end();}
