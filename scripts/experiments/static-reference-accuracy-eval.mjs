import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { loadSnapshot, prepareSearch } from './test-link-search.mjs';

// Freeze the previous implementation and input together. No source is executed
// except this repository's pinned, previously reviewed search implementation.
const revision = '16e5edd2a07510e466082f9419f2cfd3fbb61a84';
const previousSource = execFileSync('git', ['show', revision + ':scripts/experiments/test-link-search.mjs']);
const previous = await import('data:text/javascript;base64,' + previousSource.toString('base64'));
const snapshot = loadSnapshot(revision);
const fixture = new Map([
  ['src/core.mjs', 'export const value = 1;'],
  ['tests/comment.test.mjs', '// import "../src/core.mjs";'],
  ['tests/string.test.mjs', `const example = 'import "../src/core.mjs"';`],
  ['tests/template.test.mjs', 'const example = `import "../src/core.mjs"`;'],
  ['tests/real.test.mjs', 'import {value} from "../src/core.mjs";'],
]);
const classify = build => build(fixture).graph;
const count = graph => [...graph].filter(([path, row]) => path.startsWith('tests/') && row.edges.get('src/core.mjs') === 'import').length;
const falseBefore = count(classify(previous.prepareSearch)) - 1;
const falseAfter = count(classify(prepareSearch)) - 1;
assert.equal(falseBefore, 3); assert.equal(falseAfter, 0);
const timings = { previous: [], current: [] };
let indexes;
for (let i = 0; i < 5; i++) {
  const pair = {};
  for (const name of i % 2 ? ['current','previous'] : ['previous','current']) {
    const start = performance.now();
    pair[name] = (name === 'previous' ? previous.prepareSearch : prepareSearch)(snapshot.files);
    timings[name].push(+(performance.now() - start).toFixed(2));
  }
  indexes = pair;
}
let demoted = 0;
for (const path of indexes.previous.tests) for (const [target, kind] of indexes.previous.graph.get(path).edges) {
  if (['import','url'].includes(kind) && !['import','url'].includes(indexes.current.graph.get(path).edges.get(target))) demoted++;
}
const median = values => [...values].sort((a,b) => a-b)[2];
console.log(JSON.stringify({ revision, synthetic_false_static_before: falseBefore, synthetic_false_static_after: falseAfter,
  repository_tests: indexes.current.tests.length, repository_static_edges_demoted: demoted,
  index_p50_ms: { previous: median(timings.previous), current: median(timings.current) }, timings,
  limitation: 'Static references do not establish test coverage. Synthetic examples cover only selected syntax.' }, null, 2));
