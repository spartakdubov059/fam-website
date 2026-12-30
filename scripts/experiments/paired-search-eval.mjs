import { readFileSync, writeFileSync } from 'node:fs';
import { loadSnapshot, prepareLexical, legacyRank } from './test-link-search.mjs';
import { prepareSource, preparePaired, rankFiles, suggestPairs } from './paired-search.mjs';

const cases=JSON.parse(readFileSync('tests/fixtures/paired-search-cases.json','utf8'));
const now=()=>performance.now(), round=n=>Number(n.toFixed(2)), rows=[];
for(const c of cases) {
  let t=now();const snap=loadSnapshot(c.revision), read_ms=round(now()-t);
  t=now();const lexical=prepareLexical(snap.files), sources=prepareSource(snap.files), lexical_build_ms=round(now()-t);
  t=now();const paired=preparePaired(snap.files), paired_build_ms=round(now()-t);
  if(!snap.files.has(c.file)||!lexical.tests.includes(c.test)) throw Error('invalid_fixture');
  const baseline=()=>({files:rankFiles(sources,c.query).slice(0,2).map(x=>x.path),
    tests:legacyRank(lexical,c.query).slice(0,2).map(x=>x.path)});
  // Use the identical source ranking for both methods. This isolates the effect of pairing.
  const proposal=()=>suggestPairs(paired,c.query);
  const old=baseline(), proposed=proposal(), times={baseline:[],paired:[]};
  const source_baseline=old.files.includes(c.file), source_paired=proposed.file_candidates.includes(c.file);
  for(let i=0;i<5;i++) for(const method of i%2?['paired','baseline']:['baseline','paired']) {
    t=now();(method==='baseline'?baseline:proposal)();times[method].push(round(now()-t));
  }
  rows.push({id:c.id,revision:c.revision,expected:{file:c.file,test:c.test},read_ms,
    build_ms:{lexical:lexical_build_ms,paired:paired_build_ms},times,
    baseline:{...old,file_hit:source_baseline,test_hit:old.tests.includes(c.test),
      first:old.files[0]===c.file&&old.tests[0]===c.test},
    paired:{files:proposed.file_candidates,pairs:proposed.pairs,
      file_hit:source_paired,test_hit:proposed.pairs.some(x=>x.test===c.test),
      first:proposed.pairs[0]?.file===c.file&&proposed.pairs[0]?.test===c.test,
      exact:proposed.pairs.some(x=>x.file===c.file&&x.test===c.test)}});
}
const pct=(a,p)=>[...a].sort((x,y)=>x-y)[Math.ceil(a.length*p)-1];
const summary={};
for(const method of ['baseline','paired']) summary[method]={
  files:rows.filter(r=>r[method].file_hit).length,tests:rows.filter(r=>r[method].test_hit).length,
  first:rows.filter(r=>r[method].first).length,
  extras:rows.reduce((n,r)=>n+2-Number(r[method].test_hit),0),
  build_p50_ms:pct(rows.map(r=>r.build_ms[method==="baseline"?"lexical":"paired"]),.5),
  query_p50_ms:pct(rows.flatMap(r=>r.times[method]),.5),
  query_p95_ms:pct(rows.flatMap(r=>r.times[method]),.95)};
summary.paired.exact=rows.filter(r=>r.paired.exact).length;
const result={method:'eight frozen cases; two candidates; five alternating queries after warmup',summary,rows};
const json=JSON.stringify(result,null,2)+'\n';
if(process.argv[2]) writeFileSync(process.argv[2],json); else process.stdout.write(json);
