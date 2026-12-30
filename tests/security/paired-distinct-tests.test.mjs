import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePaired,suggestPairs} from '../../scripts/experiments/paired-search.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('distinct test slots preserve evidence and never duplicate a test',()=>{
  const files=new Map([
    ['scripts/queue.mjs','export const queue = 1;'],
    ['scripts/queue-worker.mjs','export const queue = 2;'],
    ['tests/queue.test.mjs',"import '../scripts/queue.mjs'; import '../scripts/queue-worker.mjs';"],
    ['tests/queue-worker.test.mjs',"import '../scripts/queue-worker.mjs';"],
  ]);
  const result=suggestPairs(preparePaired(files),'queue worker',{distinctTests:true});
  assert.equal(result.advisory,true);
  assert.equal(result.pairs.length,2);
  assert.equal(new Set(result.pairs.map(p=>p.test)).size,2);
  assert.ok(result.pairs.every(p=>files.has(p.file)&&files.has(p.test)));
});

test('one available test does not produce a duplicate slot',()=>{
  const files=new Map([
    ['scripts/queue.mjs','export const queue = 1;'],
    ['scripts/queue-worker.mjs','export const queue = 2;'],
    ['tests/queue.test.mjs',"import '../scripts/queue.mjs'; import '../scripts/queue-worker.mjs';"],
  ]);
  const result=suggestPairs(preparePaired(files),'queue worker',{distinctTests:true});
  assert.equal(result.pairs.length,1);
});

test('distinct mode requires explicit opt-in and cannot be combined with SQL mode',()=>{
  const cwd=fileURLToPath(new URL('../../',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,['scripts/experiments/paired-search-cli.mjs',...args],
    {cwd,encoding:'utf8',timeout:15000});
  const result=run('--distinct','HEAD','owner task lease');
  assert.equal(result.status,0,result.stderr);
  const output=JSON.parse(result.stdout);
  assert.equal(output.mode,'distinct_experiment');
  assert.equal(output.advisory,true);
  assert.equal(new Set(output.pairs.map(p=>p.test)).size,output.pairs.length);
  assert.notEqual(run('--sql','--distinct','HEAD','owner task').status,0);
});
