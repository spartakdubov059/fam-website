import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {prepareSqlPairs,suggestSqlPairs} from '../../scripts/experiments/sql-paired-search.mjs';
import {preparePaired,rankFiles} from '../../scripts/experiments/paired-search.mjs';
test('SQL symbols produce explicitly heuristic suggestions',()=>{
 const files=new Map([
  ['supabase/migrations/20260101000000_widget_claim.sql','create or replace function public.claim_widget_lease() returns boolean language sql as $$ select true $$;'],
  ['tests/sql/widget-assert.sql','select public.claim_widget_lease();'],
  ['tests/sql/unrelated-assert.sql','select 1;']
 ]);
 const result=suggestSqlPairs(prepareSqlPairs(files),'widget claim lease');
 assert.equal(result.advisory,true);
 assert.equal(result.pairs[0].kind,'sql_symbol_heuristic');
 assert.equal(result.pairs[0].test,'tests/sql/widget-assert.sql');
});
test('unmatched SQL does not claim a symbol link',()=>{
 const files=new Map([
  ['supabase/migrations/20260101000000_widget_claim.sql','create function public.claim_widget_lease() returns boolean language sql as $$ select true $$;'],
  ['tests/sql/other-assert.sql','select 1;']
 ]);
 const result=suggestSqlPairs(prepareSqlPairs(files),'widget claim lease');
 assert.ok(result.pairs.every(p=>p.kind!=='sql_symbol_heuristic'));
});
test('SQL and HTML sources are opt-in for the paired search',()=>{
 const files=new Map([
  ['supabase/migrations/20260101000000_widget.sql','create function public.widget_claim() returns bool as $$ select true $$ language sql;'],
  ['index.html','<title>widget navigation</title>']
 ]);
 assert.deepEqual(rankFiles(preparePaired(files),'widget'),[]);
 assert.equal(rankFiles(preparePaired(files,{extended:true}),'widget').length,2);
});
test('CLI only enables SQL search on explicit request and rejects invalid revisions',()=>{
 const cwd=fileURLToPath(new URL('../../',import.meta.url));
 const cli=(...args)=>spawnSync(process.execPath,['scripts/experiments/paired-search-cli.mjs',...args],
   {cwd,encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
 for(const [args,mode] of [[['HEAD','claim lease'],'paired'],[['--sql','HEAD','claim lease'],'sql_experiment']]) {
   const run=cli(...args);
   assert.equal(run.status,0,run.stderr);
   const result=JSON.parse(run.stdout);
   assert.equal(result.mode,mode);
   assert.equal(result.advisory,true);
   assert.match(result.revision,/^[a-f0-9]{40}$/);
   assert.ok(result.pairs.length<=2);
 }
 const invalid=cli('--sql','--not-a-revision','claim lease');
 assert.notEqual(invalid.status,0);
 assert.equal(invalid.stdout,'');
});
