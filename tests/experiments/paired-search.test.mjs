import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePaired,suggestPairs,rankFiles} from '../../scripts/experiments/paired-search.mjs';

test('two candidates preserve evidence and mark unlinked suggestions',()=>{
  const files=new Map([
    ['scripts/queue.mjs','export const queueLease = 1;'],
    ['scripts/helper.mjs','export {queueLease} from "./queue.mjs";'],
    ['tests/queue.test.mjs','import "../scripts/helper.mjs"; test("queueLease",()=>{});'],
    ['tests/other.test.mjs','test("other",()=>{});']
  ]);
  const result=suggestPairs(preparePaired(files),'queueLease');
  assert.equal(result.file_candidates.length,2);
  assert.equal(result.advisory,true);
  assert.ok(result.pairs.some(p=>p.kind==='indirect_static'&&p.via==='scripts/helper.mjs'));
});
test('no source candidates returns no fabricated pairs',()=>{
  const index=preparePaired(new Map([['tests/x.test.mjs','test("x",()=>{});']]));
  assert.deepEqual(rankFiles(index,'x'),[]);
  assert.deepEqual(suggestPairs(index,'x').pairs,[]);
});
test('unresolved and literal references cannot become direct evidence',()=>{
  const index=preparePaired(new Map([
    ['scripts/core.mjs','export const core=1;'],
    ['tests/a.test.mjs','const s="scripts/core.mjs"; import "../scripts/missing.mjs";']
  ]));
  assert.equal(suggestPairs(index,'core').pairs[0].kind,'possible_reference');
});

test('unrelated query does not fabricate file or test candidates',()=>{
  const index=preparePaired(new Map([
    ['scripts/core.mjs','export const core=1;'],
    ['tests/core.test.mjs','import "../scripts/core.mjs";']
  ]));
  const result=suggestPairs(index,'zzzzunrelated');
  assert.deepEqual(result.file_candidates,[]);
  assert.deepEqual(result.baseline_tests,[]);
  assert.deepEqual(result.pairs,[]);
});

test('evidence-only mode abstains on literal and unlinked matches',()=>{
  const index=preparePaired(new Map([
    ['scripts/core.mjs','export const core=1;'],
    ['tests/a.test.mjs','const s="scripts/core.mjs";'],
    ['tests/b.test.mjs','import "../scripts/core.mjs";']
  ]));
  const result=suggestPairs(index,'core',{evidenceOnly:true});
  assert.ok(result.pairs.length>0);
  assert.ok(result.pairs.every(pair=>['direct_static','indirect_static'].includes(pair.kind)));
  const noLink=preparePaired(new Map([
    ['scripts/core.mjs','export const core=1;'],
    ['tests/a.test.mjs','const s="scripts/core.mjs";']
  ]));
  assert.deepEqual(suggestPairs(noLink,'core',{evidenceOnly:true}).pairs,[]);
});
