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
test('bounded constant URL hints are labelled and never executed',()=>{
  const files=new Map([
    ['src/page.html','<main/>'],
    ['tests/focused.test.mjs','// FAM_TARGET: src/page.html\nconst target="src/page.html";\nnew URL("../" + target, import.meta.url);'],
    ['tests/other.test.mjs','new URL("../src/page.html", import.meta.url);'],
    ['tests/unsafe.test.mjs','const target=process.exit(); new URL("../" + target, import.meta.url);'],
    ['tests/ambiguous.test.mjs','const target="a"; function f(){ const target="b"; } new URL("../" + target, import.meta.url);']
  ]);
  const result=searchRelated(prepareSearch(files),'src/page.html','focused',3);
  assert.equal(result.suggestions[0].kind,'declared_constant_url');
  assert.ok(result.unmatched_tests.some(x=>x.path==='tests/focused.test.mjs' && x.reason==='declared_and_constant_url_heuristic'));
  assert.ok(!result.static_links.some(x=>x.path==='tests/focused.test.mjs'));
  assert.ok(!result.suggestions.some(x=>x.path==='tests/unsafe.test.mjs' && x.kind!=='unmatched'));
  assert.ok(!result.suggestions.some(x=>x.path==='tests/ambiguous.test.mjs' && x.kind!=='unmatched'));
});

test('examples in comments, strings and templates are not static imports', () => {
  const files = new Map([
    ['src/core.mjs', 'export const value = 1;'],
    ['tests/comment.test.mjs', '// import "../src/core.mjs";\n/* new URL("../src/core.mjs", import.meta.url) */'],
    ['tests/string.test.mjs', `const example = 'import "../src/core.mjs"';`],
    ['tests/template.test.mjs', 'const example = `import "../src/core.mjs"`;'],
    ['tests/nested.test.mjs', 'const example = `outer ${`import "../src/core.mjs"`}`;'],
    ['tests/real.test.mjs', 'import {value} from "../src/core.mjs";'],
  ]);
  const result = searchRelated(prepareSearch(files), 'src/core.mjs', '', 3);
  assert.deepEqual(result.static_links.map(x => x.path), ['tests/real.test.mjs']);
  for (const name of ['comment', 'string', 'template', 'nested'])
    assert.ok(result.unmatched_tests.some(x => x.path === `tests/${name}.test.mjs`));
});
