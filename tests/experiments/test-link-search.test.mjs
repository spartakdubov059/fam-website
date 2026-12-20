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

test('literal import cache-busters retain the source link without accepting arbitrary queries',()=>{
  const files=new Map([['src/a.ts',''],['tests/a.test.ts','']]);
  const r=references('tests/a.test.ts',
    'await import("../src/a.ts?runtime-test"); await import("../src/a.ts?x=other");',files);
  assert.equal(r.edges.get('src/a.ts'),'import');
  assert.deepEqual(r.unresolved,['../src/a.ts?x=other']);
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

test("explicit Deno suites without test suffix remain discoverable", async () => {
  const { testPaths, prepareSearch, searchRelated } = await import("../../scripts/experiments/test-link-search.mjs");
  const files = new Map([
    ["src/worker.ts", "export const work = 1;"],
    ["tests/edge/worker-rehearsal.ts", 'Deno.test("worker", async () => import("../../src/worker.ts?isolated"));'],
    ["tests/edge/helper.ts", 'import "../../src/worker.ts";'],
    ["src/other.ts", 'Deno.test("not a test suite", () => {});'],
  ]);
  assert.deepEqual(testPaths(files), ["tests/edge/worker-rehearsal.ts"]);
  const found = searchRelated(prepareSearch(files), "src/worker.ts");
  assert.equal(found.static_links[0]?.path, "tests/edge/worker-rehearsal.ts");
});

test('SQL setup is visible as uncertain and cannot outrank assertion suites', async () => {
  const { testPaths, uncertainSqlPaths } = await import('../../scripts/experiments/test-link-search.mjs');
  const files = new Map([
    ['src/queue.sql', 'create table queue(id int);'],
    ['tests/sql/queue-bootstrap.sql', '-- raise exception is described here\ncreate table queue(id int);'],
    ['tests/sql/queue-assert.sql', "do $$ begin if false then raise exception 'failed'; end if; end $$;"],
    ['tests/sql/queue-tap.sql', 'select ok(true);'],
    ['tests/sql/queue-psql.sql', 'if failure then\n\\quit 1'],
    ['tests/sql/ambiguous.sql', 'select count(*) from queue;'],
  ]);
  assert.deepEqual(testPaths(files), ['tests/sql/queue-assert.sql', 'tests/sql/queue-psql.sql', 'tests/sql/queue-tap.sql']);
  assert.deepEqual(uncertainSqlPaths(files), ['tests/sql/ambiguous.sql', 'tests/sql/queue-bootstrap.sql']);
  assert.deepEqual(searchRelated(prepareSearch(files), 'src/queue.sql').uncertain_sql.map(x => x.path),
    ['tests/sql/ambiguous.sql', 'tests/sql/queue-bootstrap.sql']);
});
