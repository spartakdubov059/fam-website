import {readFileSync,writeFileSync} from 'node:fs';
import {loadSnapshot} from './test-link-search.mjs';
import {preparePaired,suggestPairs} from './paired-search.mjs';

// Frozen holdout. Co-changed files are a proxy for relevance, not coverage.
const cases=JSON.parse(readFileSync('tests/fixtures/paired-distinct-holdout.json','utf8'));
const ms=()=>performance.now(), round=n=>Number(n.toFixed(2)), rows=[];
for(const c of cases) {
  const start=ms(), snapshot=loadSnapshot(c.revision), read_ms=round(ms()-start);
  if(!snapshot.files.has(c.file)||!snapshot.files.has(c.test)) throw Error('invalid_fixture');
  let t=ms(); const index=preparePaired(snapshot.files), build_ms=round(ms()-t);
  const row={...c,read_ms,build_ms};
  for(const [name,distinctTests] of [['paired',false],['distinct',true]]) {
    const result=suggestPairs(index,c.query,{distinctTests}), times=[];
    for(let i=0;i<5;i++){t=ms();suggestPairs(index,c.query,{distinctTests});times.push(round(ms()-t));}
    row[name]={pairs:result.pairs, test_hit:result.pairs.some(p=>p.test===c.test),
      exact:result.pairs.some(p=>p.file===c.file&&p.test===c.test),
      first:result.pairs[0]?.file===c.file&&result.pairs[0]?.test===c.test,
      extra_tests:new Set(result.pairs.filter(p=>p.test!==c.test).map(p=>p.test)).size,times};
  }
  rows.push(row);
}
const summary={};
for(const name of ['paired','distinct']) {
  const times=rows.flatMap(r=>r[name].times).sort((a,b)=>a-b);
  summary[name]={test_hits:rows.filter(r=>r[name].test_hit).length,
    exact:rows.filter(r=>r[name].exact).length,first:rows.filter(r=>r[name].first).length,
    extra_tests:rows.reduce((n,r)=>n+r[name].extra_tests,0),query_p50_ms:times[Math.ceil(times.length*.5)-1]};
}
const json=JSON.stringify({method:'four frozen historical co-changes; five queries per method; advisory only',summary,rows},null,2)+'\n';
// Timings vary between runners. Verify the frozen inputs and deterministic
// suggestions separately from measured durations and machine-dependent scores.
function comparable(result) {
  const project=mode=>({test_hit:mode.test_hit,exact:mode.exact,first:mode.first,
    extra_tests:mode.extra_tests,pairs:mode.pairs.map(({file,test,kind,via})=>({file,test,kind,via}))});
  const counts=mode=>({test_hits:mode.test_hits,exact:mode.exact,first:mode.first,extra_tests:mode.extra_tests});
  return {
    summary:{paired:counts(result.summary.paired),distinct:counts(result.summary.distinct)},
    rows:result.rows.map(({revision,file,test,query,paired,distinct})=>({
      revision,file,test,query,paired:project(paired),distinct:project(distinct),
    })),
  };
}
if(process.argv[2]==='--verify') {
  const saved=JSON.parse(readFileSync(process.argv[3],'utf8'));
  if(JSON.stringify(comparable(saved))!==JSON.stringify(comparable({rows,summary}))) {
    console.error('Сохранённые подсказки отличаются от повторного прогона.');
    process.exitCode=1;
  } else console.log('Сохранённые подсказки совпадают; время не сравнивается.');
} else if(process.argv[2]) writeFileSync(process.argv[2],json);
else process.stdout.write(json);
