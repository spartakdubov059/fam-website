import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadSnapshot, prepareSearch, legacyRank } from './test-link-search.mjs';
import { changedFileTestHints } from './changed-file-test-hints.mjs';

const cases = JSON.parse(readFileSync('tests/fixtures/paired-two-file-holdout.json', 'utf8'));
const round = n => Number(n.toFixed(2));
const rows = [];
for (const c of cases) {
  if (!/^[0-9a-f]{40}$/.test(c.revision) || c.pairs.length !== 2) throw Error('invalid_case');
  const changed = new Set(execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', c.revision], {encoding:'utf8'}).trim().split('\n'));
  if (c.pairs.some(p => !changed.has(p.file) || !changed.has(p.test))) throw Error('not_a_cochange');
  let start = performance.now();
  const snapshot = loadSnapshot(c.revision + '^');
  const read_ms = round(performance.now() - start);
  if (c.pairs.some(p => !snapshot.files.has(p.file) || !snapshot.files.has(p.test))) throw Error('missing_parent_file');
  start = performance.now();
  const index = prepareSearch(snapshot.files);
  const build_ms = round(performance.now() - start);
  const files = c.pairs.map(p => p.file);
  const baseline = () => files.map(file => legacyRank(index, c.query + ' ' + file)
    .filter(x => x.score > 0).slice(0, 2).map(x => ({path:x.path, kind:'lexical'})));
  const linked = () => changedFileTestHints(index, files, c.query).results
    .map(r => r.suggestions.map(({path,kind}) => ({path,kind})));
  const row = { ...c, snapshot:snapshot.sha, read_ms, build_ms };
  const methods = { baseline, linked };
  const suggestions = Object.fromEntries(Object.entries(methods).map(([k,run]) => [k,run()]));
  const times = {baseline:[], linked:[]};
  for (let i=0; i<5; i++) {
    for (const name of i%2 ? ['linked','baseline'] : ['baseline','linked']) {
      start = performance.now(); methods[name](); times[name].push(round(performance.now()-start));
    }
  }
  for (const name of Object.keys(methods)) {
    const results = suggestions[name].map((list,i) => {
      const position = list.findIndex(x => x.path === c.pairs[i].test);
      return {suggestions:list, hit:position>=0, first:position===0,
        extra:list.filter(x=>x.path!==c.pairs[i].test).length};
    });
    row[name] = {results,times:times[name]};
  }
  rows.push(row);
}
const summary = {};
for (const name of ['baseline','linked']) {
  const results = rows.flatMap(r=>r[name].results);
  const times = rows.flatMap(r=>r[name].times).sort((a,b)=>a-b);
  summary[name] = {hits:results.filter(r=>r.hit).length, first:results.filter(r=>r.first).length,
    extra:results.reduce((n,r)=>n+r.extra,0), query_p50_ms:times[Math.ceil(times.length/2)-1]};
}
const result = {method:'three frozen historical cochanges; two explicit files per query; parent snapshots; five alternating timings; advisory only', summary, rows};
const comparable = r => ({
  summary:Object.fromEntries(Object.entries(r.summary).map(([k,v])=>[k,{hits:v.hits,first:v.first,extra:v.extra}])),
  rows:r.rows.map(({revision,snapshot,pairs,query,baseline,linked})=>({revision,snapshot,pairs,query,
    baseline:baseline.results,linked:linked.results}))
});
if (process.argv[2] === '--verify') {
  if (JSON.stringify(comparable(JSON.parse(readFileSync(process.argv[3],'utf8')))) !== JSON.stringify(comparable(result)))
    throw Error('suggestions_changed');
  console.log('Frozen suggestions verified; timings excluded.');
} else if (process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(result,null,2)+'\n');
else console.log(JSON.stringify(result,null,2));
