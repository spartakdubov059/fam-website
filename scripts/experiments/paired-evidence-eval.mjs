import {readFileSync,writeFileSync} from 'node:fs';
import {loadSnapshot} from './test-link-search.mjs';
import {preparePaired,suggestPairs} from './paired-search.mjs';

// Frozen before evaluation. Co-change is a relevance proxy, not coverage.
// Compare unchanged ranking against returning only static-link evidence.
const cases=JSON.parse(readFileSync('tests/fixtures/paired-evidence-holdout.json','utf8'));
const ms=()=>performance.now(), round=n=>Number(n.toFixed(2)), rows=[];
for(const c of cases) {
  let t=ms(); const snapshot=loadSnapshot(c.revision), read_ms=round(ms()-t);
  if(!snapshot.files.has(c.file)||!snapshot.files.has(c.test)) throw Error('invalid_fixture');
  t=ms(); const index=preparePaired(snapshot.files), build_ms=round(ms()-t);
  const row={...c,read_ms,build_ms};
  for(const [name,evidenceOnly] of [['baseline',false],['linked',true]]) {
    t=ms(); const {pairs}=suggestPairs(index,c.query,{evidenceOnly}); const query_ms=round(ms()-t);
    row[name]={pairs:pairs.map(({file,test,kind,via})=>({file,test,kind,via})),
      exact:pairs.some(p=>p.file===c.file&&p.test===c.test),
      test_hit:pairs.some(p=>p.test===c.test),query_ms};
  }
  rows.push(row);
}
const summary={};
for(const name of ['baseline','linked']) {
  const pairs=rows.flatMap(r=>r[name].pairs);
  summary[name]={exact:rows.filter(r=>r[name].exact).length,test_hits:rows.filter(r=>r[name].test_hit).length,
    pairs:pairs.length,unconfirmed:pairs.filter(p=>!['direct_static','indirect_static'].includes(p.kind)).length,
    empty:rows.filter(r=>r[name].pairs.length===0).length};
}
const output={method:'three frozen historical co-changes; static links do not prove coverage; one query per mode',summary,rows};
const json=JSON.stringify(output,null,2)+'\n';
function comparable(value) {
  return {summary:value.summary,rows:value.rows.map(({revision,file,test,query,baseline,linked})=>{
    const project=({pairs,exact,test_hit})=>({pairs,exact,test_hit});
    return {revision,file,test,query,baseline:project(baseline),linked:project(linked)};
  })};
}
if(process.argv[2]==='--verify') {
  const saved=JSON.parse(readFileSync(process.argv[3],'utf8'));
  if(JSON.stringify(comparable(saved))!==JSON.stringify(comparable(output))) {
    console.error('Frozen search evidence differs'); process.exitCode=1;
  } else console.log('Frozen search evidence matches; timing excluded.');
} else if(process.argv[2]) writeFileSync(process.argv[2],json); else process.stdout.write(json);
