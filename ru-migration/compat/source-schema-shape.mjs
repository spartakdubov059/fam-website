import {readFileSync} from 'node:fs';

const baseline=JSON.parse(readFileSync(new URL('./source-schema-baseline-2026-12-03.json',import.meta.url),'utf8'));
const BEGIN='BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY';
const scopes="n.nspname IN ('public','private')";
const fail=code=>({ok:false,code,live_import_authorized:false});

// Compare only the recorded structural properties. Defaults, checks, policies,
// triggers and grants require separate review. No application rows are read.
export function compareSourceSchemaShape({tables,columns,primaryKeys,foreignKeys},expected=baseline){
  if(![tables,columns,primaryKeys,foreignKeys].every(Array.isArray))throw Error('INVALID_SCHEMA_METADATA');
  const actual=new Map();
  for(const row of tables){
    const name=row.schema_name+'.'+row.table_name;
    if(actual.has(name)||typeof row.rls!=='boolean')throw Error('INVALID_SCHEMA_METADATA');
    actual.set(name,{rls:row.rls,columns:new Map(),primary_key:[],foreign_keys:[]});
  }
  for(const row of columns){
    const table=actual.get(row.schema_name+'.'+row.table_name);
    if(!table||table.columns.has(row.column_name))throw Error('INVALID_SCHEMA_METADATA');
    table.columns.set(row.column_name,row.data_type);
  }
  for(const row of primaryKeys){
    const table=actual.get(row.schema_name+'.'+row.table_name);
    if(!table||table.primary_key.includes(row.column_name))throw Error('INVALID_SCHEMA_METADATA');
    table.primary_key.push(row.column_name);
  }
  for(const row of foreignKeys){
    const table=actual.get(row.schema_name+'.'+row.table_name);
    if(!table)throw Error('INVALID_SCHEMA_METADATA');
    table.foreign_keys.push([row.column_name,row.target_schema+'.'+row.target_table,row.target_column]);
  }
  const differences=[];
  for(const name of [...new Set([...Object.keys(expected),...actual.keys()])].sort()){
    const e=expected[name],a=actual.get(name);
    if(!e||!a){differences.push({table:name,property:e?'missing_table':'unexpected_table'});continue;}
    if(e.rls!==a.rls)differences.push({table:name,property:'rls'});
    const fields=[...a.columns].sort(([x],[y])=>x.localeCompare(y));
    const wanted=Object.entries(e.columns).sort(([x],[y])=>x.localeCompare(y));
    if(JSON.stringify(fields)!==JSON.stringify(wanted))differences.push({table:name,property:'columns'});
    if(JSON.stringify(e.primary_key)!==JSON.stringify(a.primary_key))differences.push({table:name,property:'primary_key'});
    const sortLinks=links=>links.map(x=>JSON.stringify(x)).sort();
    if(JSON.stringify(sortLinks(e.foreign_keys))!==JSON.stringify(sortLinks(a.foreign_keys)))
      differences.push({table:name,property:'foreign_keys'});
  }
  return differences.length?{...fail('SOURCE_SCHEMA_SHAPE_REVIEW_REQUIRED'),differences}
    :{ok:true,code:'SOURCE_SCHEMA_SHAPE_MATCHED',table_count:actual.size,live_import_authorized:false};
}

// Uses the caller's restricted pool or coordinated snapshot. All statements
// are fixed metadata queries, and the transaction is explicitly read-only.
export async function inspectSourceSchemaShape(pool){
  let client,begun=false;
  try{
    client=await pool.connect();await client.query(BEGIN);begun=true;
    const tables=await client.query(`SELECT n.nspname AS schema_name,c.relname AS table_name,c.relrowsecurity AS rls
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p') AND ${scopes} ORDER BY n.nspname,c.relname`);
    const columns=await client.query(`SELECT i.table_schema AS schema_name,i.table_name,i.column_name,i.data_type
      FROM information_schema.columns i JOIN pg_catalog.pg_namespace n ON n.nspname=i.table_schema
      JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=i.table_name
      WHERE c.relkind IN ('r','p') AND ${scopes}
      ORDER BY i.table_schema,i.table_name,i.ordinal_position`);
    const primaryKeys=await client.query(`SELECT n.nspname AS schema_name,c.relname AS table_name,a.attname AS column_name
      FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY AS key(attnum,ord)
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=key.attnum
      WHERE k.contype='p' AND ${scopes} ORDER BY n.nspname,c.relname,key.ord`);
    const foreignKeys=await client.query(`SELECT n.nspname AS schema_name,c.relname AS table_name,a.attname AS column_name,
      tn.nspname AS target_schema,tc.relname AS target_table,ta.attname AS target_column
      FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_catalog.pg_class tc ON tc.oid=k.confrelid JOIN pg_catalog.pg_namespace tn ON tn.oid=tc.relnamespace
      CROSS JOIN LATERAL unnest(k.conkey,k.confkey) AS key(src,dst)
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=key.src
      JOIN pg_catalog.pg_attribute ta ON ta.attrelid=tc.oid AND ta.attnum=key.dst
      WHERE k.contype='f' AND ${scopes} ORDER BY n.nspname,c.relname,a.attname`);
    const result=compareSourceSchemaShape({tables:tables.rows,columns:columns.rows,
      primaryKeys:primaryKeys.rows,foreignKeys:foreignKeys.rows});
    await client.query('COMMIT');begun=false;return result;
  }catch{return fail('SOURCE_SCHEMA_SHAPE_READ_FAILED');}
  finally{if(begun)try{await client.query('ROLLBACK');}catch{};client?.release();}
}
