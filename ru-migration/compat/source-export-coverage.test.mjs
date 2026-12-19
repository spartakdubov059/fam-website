import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const manifest=JSON.parse(readFileSync(new URL('./source-export-coverage.json',import.meta.url)));
const catalog=readFileSync(new URL('../'+manifest.catalog,import.meta.url),'utf8');

test('each reviewed source table has one explicit disposition and existing artifact',()=>{
  const names=[...catalog.matchAll(/^\|\s*((?:public|private)\.[a-z0-9_]+)\s*\|/gm)].map(m=>m[1]);
  const actual=manifest.tables.map(row=>row.table);
  assert.equal(new Set(actual).size,actual.length);
  assert.deepEqual([...actual].sort(),names.sort());
  for(const row of manifest.tables){
    assert.ok(['exporter','review_required','link_gated','restart','unresolved'].includes(row.state),row.table);
    assert.ok(row.gate, row.table);
    if(['exporter','review_required','link_gated'].includes(row.state)){
      assert.match(row.artifact,/^[a-z0-9-]+\.mjs$/);
      assert.ok(existsSync(new URL('./'+row.artifact,import.meta.url)),row.table);
    }else assert.equal(row.artifact,null);
  }
  const schoolAccounts=manifest.tables.find(row=>row.table==='public.school_accounts');
  assert.equal(schoolAccounts.state,'review_required');
  assert.ok(manifest.supplemental.some(row=>row.table===schoolAccounts.table&&row.artifact===schoolAccounts.artifact));
});
