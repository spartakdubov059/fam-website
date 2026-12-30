import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadSnapshot, prepareLexical, legacyRank } from './test-link-search.mjs';
import { prepareSource, preparePaired, rankFiles, suggestPairs } from './paired-search.mjs';

// Historical co-changes are relevance proxies, not proof of test coverage.
// Search the parent revision so the changed code cannot leak into the index.
const cases = JSON.parse(readFileSync('tests/fixtures/paired-search-new-holdout.json', 'utf8'));
const round = n => Number(n.toFixed(2));
const rows = [];
for (const c of cases) {
  if (!/^[a-f0-9]{40}$/.test(c.revision)) throw Error('invalid_revision');
  const changed = new Set(execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', c.revision],
    { encoding: 'utf8' }).trim().split('\n'));
  if (!changed.has(c.file) || !changed.has(c.test)) throw Error('not_historical_cochange');
  let start = performance.now();
  const snap = loadSnapshot(c.revision + '^');
  const read_ms = round(performance.now() - start);
  if (!snap.files.has(c.file) || !snap.files.has(c.test)) throw Error('missing_parent_file');
  start = performance.now();
  const lexical = prepareLexical(snap.files), sources = prepareSource(snap.files);
  const baseline_build_ms = round(performance.now() - start);
  start = performance.now();
  const index = preparePaired(snap.files);
  const paired_build_ms = round(performance.now() - start);
  const baseline = () => {
    const files = rankFiles(sources, c.query).slice(0, 2).map(x => x.path);
    const tests = legacyRank(lexical, c.query).slice(0, 2).map(x => x.path);
    return files.map((file, i) => ({ file, test: tests[i] }));
  };
  const ordinary = () => suggestPairs(index, c.query).pairs;
  const paired = () => suggestPairs(index, c.query, { distinctTests: true }).pairs;
  const methods = { baseline, ordinary, paired }, timings = { baseline: [], ordinary: [], paired: [] };
  const results = Object.fromEntries(Object.entries(methods).map(([k, fn]) => [k, fn()]));
  for (let i = 0; i < 5; i++) for (const name of i % 2 ? ['paired','ordinary','baseline'] : ['baseline','ordinary','paired']) {
    start = performance.now(); methods[name](); timings[name].push(round(performance.now() - start));
  }
  const metrics = pairs => ({
    file_hit: pairs.some(p => p.file === c.file), test_hit: pairs.some(p => p.test === c.test),
    exact: pairs.some(p => p.file === c.file && p.test === c.test),
    first: pairs[0]?.file === c.file && pairs[0]?.test === c.test,
    extra_tests: pairs.filter(p => p.test !== c.test).length, pairs
  });
  rows.push({ ...c, snapshot: snap.sha, read_ms, baseline_build_ms, paired_build_ms, timings,
    baseline: metrics(results.baseline), ordinary: metrics(results.ordinary), paired: metrics(results.paired) });
}
const percentile = (values, p) => [...values].sort((a,b) => a-b)[Math.ceil(values.length*p)-1];
const summary = Object.fromEntries(['baseline','ordinary','paired'].map(name => [name, {
  file_hits: rows.filter(r => r[name].file_hit).length, test_hits: rows.filter(r => r[name].test_hit).length,
  exact_pairs: rows.filter(r => r[name].exact).length, first_pairs: rows.filter(r => r[name].first).length,
  extra_tests: rows.reduce((n,r) => n + r[name].extra_tests, 0),
  build_p50_ms: percentile(rows.map(r => r[(name === 'baseline' ? 'baseline' : 'paired') + '_build_ms']), .5),
  query_p50_ms: percentile(rows.flatMap(r => r.timings[name]), .5),
  query_p95_ms: percentile(rows.flatMap(r => r.timings[name]), .95)
}]));
const result = { method: 'four frozen historical co-changes; parent snapshots; two distinct tests; five alternating queries; advisory only', summary, rows };
function comparable(value) {
  return { rows: value.rows.map(row => ({ revision: row.revision, snapshot: row.snapshot,
    ...Object.fromEntries(['baseline','ordinary','paired'].map(name => [name, {
      ...row[name], pairs: row[name].pairs.map(({file,test,kind,via}) => ({file,test,kind,via}))
    }])) })) };
}
if (process.argv[2] === '--verify') {
  const saved = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  if (JSON.stringify(comparable(saved)) !== JSON.stringify(comparable(result))) throw Error('suggestions_changed');
  console.log('Frozen suggestions verified; timings excluded.');
} else if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n');
else console.log(JSON.stringify(result, null, 2));
