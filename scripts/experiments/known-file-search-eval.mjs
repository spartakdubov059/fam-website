import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadSnapshot, prepareSearch, legacyRank, searchRelated } from './test-link-search.mjs';

// A known changed file is supplied to BOTH methods. Historical co-change is
// a relevance proxy, not a coverage claim. This tool never changes CI.
const cases = JSON.parse(readFileSync('tests/fixtures/known-file-search-holdout.json', 'utf8'));
const round = n => Number(n.toFixed(2));
const rows = [];
for (const c of cases) {
  if (!/^[0-9a-f]{40}$/.test(c.revision)) throw Error('invalid_revision');
  const changed = new Set(execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', c.revision],
    { encoding: 'utf8' }).trim().split('\n'));
  if (!changed.has(c.file) || !changed.has(c.test)) throw Error('not_a_historical_cochange');
  let start = performance.now();
  // Search the parent, so changes introduced by the answer cannot leak
  // into the index used to predict the relevant test.
  const snapshot = loadSnapshot(c.revision + '^');
  const read_ms = round(performance.now() - start);
  if (!snapshot.files.has(c.file) || !snapshot.files.has(c.test)) throw Error('invalid_frozen_case');
  start = performance.now();
  const index = prepareSearch(snapshot.files);
  const build_ms = round(performance.now() - start);
  const baseline = () => legacyRank(index, c.query + ' ' + c.file).filter(x => x.score > 0).slice(0, 2)
    .map(x => ({ path: x.path, kind: 'lexical' }));
  const linked = () => searchRelated(index, c.file, c.query, 2).suggestions
    .map(({ path, kind }) => ({ path, kind }));
  const row = { ...c, snapshot: snapshot.sha, read_ms, build_ms };
  for (const [name, run] of [['baseline', baseline], ['linked', linked]]) {
    const suggestions = run(), times = [];
    for (let i = 0; i < 5; i++) {
      start = performance.now(); run(); times.push(round(performance.now() - start));
    }
    const position = suggestions.findIndex(x => x.path === c.test);
    row[name] = { suggestions, hit: position >= 0, first: position === 0,
      extra: suggestions.filter(x => x.path !== c.test).length, times };
  }
  rows.push(row);
}
const summary = {};
for (const name of ['baseline', 'linked']) {
  const times = rows.flatMap(r => r[name].times).sort((a,b) => a-b);
  summary[name] = { hits: rows.filter(r => r[name].hit).length,
    first: rows.filter(r => r[name].first).length,
    extra: rows.reduce((n,r) => n + r[name].extra, 0),
    query_p50_ms: times[Math.ceil(times.length / 2) - 1] };
}
const result = { method: 'four frozen historical co-changes; parent snapshots; same known file; five timed queries per method; advisory only', summary, rows };
const comparable = r => ({ summary: Object.fromEntries(Object.entries(r.summary).map(([k,v]) =>
  [k, { hits:v.hits, first:v.first, extra:v.extra }])),
  rows: r.rows.map(({ revision, snapshot, file, test, query, baseline, linked }) => ({ revision, snapshot, file, test, query,
    baseline: baseline.suggestions, linked: linked.suggestions })) });
if (process.argv[2] === '--verify') {
  const saved = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  if (JSON.stringify(comparable(saved)) !== JSON.stringify(comparable(result))) throw Error('suggestions_changed');
  console.log('Frozen suggestions verified; timings excluded.');
} else if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n');
else console.log(JSON.stringify(result, null, 2));
