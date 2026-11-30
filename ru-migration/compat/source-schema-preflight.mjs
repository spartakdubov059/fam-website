// Read-only lexical triage. Not a PostgreSQL parser, schema dump or execution proof.
// No DB client, subprocess, network access or real rows.
import {readdirSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

const filename=/^\d{14}_[A-Za-z0-9_-]+\.sql$/;
const LIMIT_FILES=1000, LIMIT_FILE_BYTES=2*1024*1024, LIMIT_TOTAL_BYTES=32*1024*1024;

// Remove comments and string/function bodies while preserving offsets and line breaks.
// Deliberately only unquoted public schema identifiers are analyzed.
function maskSql(sql){
 let pos=0, out='';
 const blank=s=>s.replace(/[^\r\n]/g,' ');
 while(pos<sql.length){
  const rest=sql.slice(pos);
  if(rest.startsWith('--')){
   const end=sql.indexOf('\n',pos);
   const next=end<0?sql.length:end;
   out+=blank(sql.slice(pos,next));pos=next;continue;
  }
  if(rest.startsWith('/*')){
   let depth=1,i=pos+2;
   while(i<sql.length&&depth){
    if(sql.startsWith('/*',i)){depth++;i+=2;}
    else if(sql.startsWith('*/',i)){depth--;i+=2;}
    else i++;
   }
   if(depth)throw new Error('unterminated SQL block comment');
   out+=blank(sql.slice(pos,i));pos=i;continue;
  }
  if(sql[pos]==="'"){
   let i=pos+1,closed=false;
   const escape=pos>0&&/[eE]/.test(sql[pos-1])&&(pos<2||!/[A-Za-z0-9_$]/.test(sql[pos-2]));
   while(i<sql.length){
    if(escape&&sql[i]==='\\'){i+=2;continue;}
    if(sql[i]==="'"&&sql[i+1]==="'"){i+=2;continue;}
    if(sql[i++]==="'"){closed=true;break;}
   }
   if(!closed)throw new Error('unterminated SQL string');
   out+=blank(sql.slice(pos,i));pos=i;continue;
  }
  if(sql[pos]==='"'){
   let i=pos+1,closed=false;
   while(i<sql.length){
    if(sql[i]==='"'&&sql[i+1]==='"'){i+=2;continue;}
    if(sql[i++]==='"'){closed=true;break;}
   }
   if(!closed)throw new Error('unterminated SQL quoted identifier');
   out+=blank(sql.slice(pos,i));pos=i;continue;
  }
  if(sql[pos]==='$'){
   const tag=/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest)?.[0];
   if(tag){
    const end=sql.indexOf(tag,pos+tag.length);
    if(end<0)throw new Error('unterminated SQL dollar quote');
    const next=end+tag.length;
    out+=blank(sql.slice(pos,next));pos=next;continue;
   }
  }
  out+=sql[pos++];
 }
 return out;
}

export function inspectSourceSchemaPrerequisites(files){
 if(!Array.isArray(files)||files.length<1||files.length>LIMIT_FILES)throw new Error('invalid migration inventory');
 const names=new Set();let bytes=0;
 for(const f of files){
  if(!f||typeof f.name!=='string'||!filename.test(f.name)||names.has(f.name)||typeof f.sql!=='string')throw new Error('invalid or duplicate migration file');
  names.add(f.name);const size=Buffer.byteLength(f.sql);bytes+=size;
  if(size>LIMIT_FILE_BYTES||bytes>LIMIT_TOTAL_BYTES)throw new Error('migration inventory byte limit');
 }
 const definitions=new Map(), firstUse=new Map();
 const table='public\\s*\\.\\s*([a-z_][a-z0-9_]*)\\b';
 const patterns=[
  ['create',new RegExp('\\bCREATE\\s+(?:(?:UNLOGGED|TEMPORARY|TEMP)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?'+table,'gi')],
  ['alter',new RegExp('\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?'+table,'gi')],
  ['reference',new RegExp('\\bREFERENCES\\s+'+table,'gi')],
  ['policy',new RegExp('\\b(?:CREATE|DROP|ALTER)\\s+POLICY\\s+[^;]*?\\bON\\s+'+table,'gi')],
 ];
 for(const file of [...files].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
  const masked=maskSql(file.sql), events=[];
  for(const [kind,pattern] of patterns){
   for(const hit of masked.matchAll(pattern))events.push({kind,table:hit[1].toLowerCase(),offset:hit.index});
  }
  for(const event of events.sort((a,b)=>a.offset-b.offset)){
   const evidence={file:file.name,kind:event.kind,line:masked.slice(0,event.offset).split('\n').length};
   if(event.kind==='create'){
    if(!definitions.has(event.table))definitions.set(event.table,evidence);
   }else if(!definitions.has(event.table)&&!firstUse.has(event.table)){
    firstUse.set(event.table,evidence);
   }
  }
 }
 const prerequisites=[...firstUse.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([table,evidence])=>({
  table,first_use:evidence,first_create:definitions.get(table)||null,
  finding:definitions.has(table)?'used_before_visible_create':'no_visible_create',
 }));
 return {migration_files:files.length,visible_public_create_count:definitions.size,
  prerequisites,source_catalog_complete:false,live_import_authorized:false,
  method:'lexical_only_unquoted_public_ddl'};
}

export function readLocalSourceInventory(root=new URL('../../',import.meta.url)){
 const inventory=readFileSync(new URL('ru-migration/SUPABASE_MIGRATION_INVENTORY_2026-11-20.md',root),'utf8');
 const expected=new Set([...inventory.matchAll(/`(?:supabase\/migrations\/)?(\d{14}_[A-Za-z0-9_-]+\.sql)`/g)].map(m=>m[1]));
 const files=[];
 for(const directory of ['supabase/migrations/','ru-migration/source-reference/supabase-migrations/']){
  const url=new URL(directory,root);
  for(const entry of readdirSync(url,{withFileTypes:true})){
   if(!entry.name.endsWith('.sql'))continue;
   if(!entry.isFile()||!filename.test(entry.name))throw new Error('invalid SQL archive entry');
   files.push({name:entry.name,sql:readFileSync(new URL(entry.name,url),'utf8')});
  }
 }
 if(files.length!==expected.size||files.some(f=>!expected.has(f.name)))throw new Error('SQL archive and inventory disagree');
 return files;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const report=inspectSourceSchemaPrerequisites(readLocalSourceInventory());
 console.log(JSON.stringify(report,null,2));
}
