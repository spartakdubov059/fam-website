import { readFileSync, writeFileSync } from 'node:fs';
import { loadSnapshot, prepareSearch, legacyRank, searchRelated } from './test-link-search.mjs';

const cases=JSON.parse(readFileSync('tests/fixtures/test-link-benchmark.json','utf8'));
const rows=[], snapshots=new Map();
const now=()=>performance.now();
for(const c of cases) {
  let index=snapshots.get(c.revision), indexMs=0, readMs=0;
  if(!index) {
    let t=now();
    const snapshot=loadSnapshot(c.revision);
    readMs=Math.round(now()-t);
    t=now();
    index=prepareSearch(snapshot.files);
    indexMs=Math.round(now()-t);
    snapshots.set(c.revision,index);
  }
  if(!index.files.has(c.file)||c.expected.some(p=>!index.tests.includes(p))) throw Error('invalid_fixture_'+c.id);
  let t=now();
  const baseline=legacyRank(index,c.query+' '+c.file).slice(0,3).map(x=>x.path);
  const baselineMs=now()-t;
  t=now();
  const found=searchRelated(index,c.file,c.query,3);
  const linkMs=now()-t;
  const proposed=found.suggestions.map(x=>x.path);
  const score=paths=>({
    top1:c.expected.includes(paths[0]),
    hits:paths.filter(p=>c.expected.includes(p)).length,
    missed:c.expected.filter(p=>!paths.includes(p)),
    extra:paths.filter(p=>!c.expected.includes(p)),
    paths
  });
  rows.push({id:c.id,file:c.file,expected:c.expected,possible_indirect:c.possible_indirect||[],
    read_ms:readMs,index_ms:indexMs,baseline_ms:Number(baselineMs.toFixed(2)),link_ms:Number(linkMs.toFixed(2)),
    baseline:score(baseline),links:score(proposed),
    suggestions:found.suggestions.map(({path,kind,via})=>({path,kind,via})),
    static_link_count:found.static_links.length,unmatched_count:found.unmatched_tests.length,
    unresolved_reference_count:found.unresolved_references.length,
    static_links:found.static_links.map(({path,kind,via})=>({path,kind,via}))});
}
function aggregate(key) {
  const hits=rows.reduce((n,r)=>n+r[key].hits,0);
  const extra=rows.reduce((n,r)=>n+r[key].extra.length,0);
  const missed=rows.reduce((n,r)=>n+r[key].missed.length,0);
  return {top1:rows.filter(r=>r[key].top1).length,hits,extra,missed,
    precision:hits/(hits+extra||1),recall:hits/(hits+missed||1),
    query_ms:rows.reduce((n,r)=>n+r[key==='baseline'?'baseline_ms':'link_ms'],0)};
}
const result={cases:rows.length,limit:3,baseline:aggregate('baseline'),links:aggregate('links'),
  read_ms:rows.reduce((n,r)=>n+r.read_ms,0),index_ms:rows.reduce((n,r)=>n+r.index_ms,0),rows};
const json=JSON.stringify(result,null,2)+'\n';
if(process.argv[2]) writeFileSync(process.argv[2],json);
else process.stdout.write(json);
