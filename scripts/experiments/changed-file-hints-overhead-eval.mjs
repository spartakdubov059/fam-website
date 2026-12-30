import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { loadSnapshot, prepareSearch, searchRelated } from './test-link-search.mjs';
import { changedFileTestHints } from './changed-file-test-hints.mjs';

// Previous implementation for valid inputs. Compare exact results on the same index.
function previous(index, files, query) {
  const results = files.map(file => {
    const found = searchRelated(index, file, query, 2);
    return { file, suggestions: found.suggestions,
      static_links: found.static_links.map(({path, kind, via}) => ({path, kind, via})),
      unconfirmed_tests: found.unmatched_tests };
  });
  return { advisory: true, coverage_verified: false, results,
    unresolved_references: searchRelated(index, files[0], query, 2).unresolved_references };
}
const start = performance.now();
const snapshot = loadSnapshot('16e5edd2a07510e466082f9419f2cfd3fbb61a84');
const loaded = performance.now();
const index = prepareSearch(snapshot.files);
const indexed = performance.now();
const files = ['scripts/fam-staff-deadlines.mjs', 'scripts/fam-owner-pr-sync.mjs'];
const query = 'staff deadline owner PR evidence';
const times = { previous: [], current: [] };
for (let i = 0; i < 10; i++) {
  let a, b;
  for (const name of i % 2 ? ['current','previous'] : ['previous','current']) {
    const t = performance.now();
    const value = (name === 'previous' ? previous : changedFileTestHints)(index, files, query);
    times[name].push(+(performance.now() - t).toFixed(3));
    if (name === 'previous') a = value; else b = value;
  }
  assert.deepEqual(b, a);
}
const p50 = xs => [...xs].sort((a,b) => a-b).slice(4,6).reduce((a,b) => a+b, 0)/2;
console.log(JSON.stringify({ revision: snapshot.sha, scope: 'two known files, ten alternating pairs; exact output equality',
  files, snapshot_ms: +(loaded-start).toFixed(2), index_ms: +(indexed-loaded).toFixed(2),
  previous_search_calls: 3, current_search_calls: 2,
  previous_p50_ms: p50(times.previous), current_p50_ms: p50(times.current), times }, null, 2));
