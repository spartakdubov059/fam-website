import test from 'node:test';
import assert from 'node:assert/strict';
import {extractFunction,consumeEvent} from '../../scripts/experiments/qwen-compact-diagnostic.mjs';
test('extracts only the requested function',()=>{
 assert.equal(extractFunction('export function a() {\n return 1;\n}\nother','export function a'),'export function a() {\n return 1;\n}');
 assert.throws(()=>extractFunction('other','missing'));
});
test('stream events expose only content and numeric token count',()=>{
 assert.equal(consumeEvent(': ping'),null);
 assert.deepEqual(consumeEvent('data: [DONE]'),{done:true});
 assert.deepEqual(consumeEvent('data: {"choices":[{"delta":{"content":"x"}}],"timings":{"predicted_n":2}}'),{content:'x',predicted:2});
});
