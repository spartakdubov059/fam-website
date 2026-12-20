import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, prepareSearch, references, searchRelated } from '../../scripts/experiments/test-link-search.mjs';

test('direct imports, URL references, indirect imports and literal references stay distinct',()=>{
  const files=new Map([
    ['src/core.mjs','export const value = 1;'],
    ['src/helper.mjs','export { value } from "./core.mjs";'],
    ['tests/core.test.mjs','import { value } from "../src/core.mjs";'],
    ['tests/url.test.mjs','const x = new URL("../src/core.mjs", import.meta.url);'],
    ['tests/helper.test.mjs','import { value } from "../src/helper.mjs";'],
    ['tests/literal.test.mjs','const x = "src/core.mjs";'],
    ['tests/dynamic.test.mjs','const x = new URL("../" + name, import.meta.url);'],
    ['tests/other.test.mjs','import "./missing.mjs";']
  ]);
  const result=searchRelated(prepareSearch(files),'src/core.mjs','value',3);
  assert.deepEqual(result.static_links.map(x=>x.kind).sort(),['direct_static','direct_static','indirect_static']);
  assert.ok(result.unmatched_tests.some(x=>x.path==='tests/literal.test.mjs'&&x.reason==='literal_only'));
  assert.ok(result.unmatched_tests.some(x=>x.path==='tests/dynamic.test.mjs'&&x.reason==='dynamic_reference'));
  assert.ok(result.unresolved_references.some(x=>x.path==='tests/other.test.mjs'&&x.unresolved_count===1));
});
test('no static match is reported without claiming a verified test',()=>{
  const index=prepareSearch(new Map([['src/a.mjs','export const a=1;'],['tests/b.test.mjs','test("other",()=>{});']]));
  const result=searchRelated(index,'src/a.mjs','other',1);
  assert.equal(result.static_links.length,0);
  assert.equal(result.suggestions[0].kind,'unmatched');
  assert.equal(result.unmatched_tests.length,1);
});
test('unknown targets and invalid limits fail closed',()=>{
  const index=buildIndex(new Map([['src/a.mjs','']]));
  assert.throws(()=>searchRelated(index,'../missing.mjs'));
  assert.throws(()=>searchRelated(index,'src/a.mjs','',0));
});
test('ambiguous extensions and external imports are not resolved as verified links',()=>{
  const files=new Map([['src/a.js',''],['src/a.ts',''],['tests/a.test.mjs','']]);
  const r=references('tests/a.test.mjs','import "../src/a"; import "node:fs";',files);
  assert.equal(r.edges.size,0);
  assert.deepEqual(r.unresolved,['../src/a']);
});
