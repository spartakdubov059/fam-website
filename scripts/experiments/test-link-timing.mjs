import { readFileSync, writeFileSync } from 'node:fs';
import { loadSnapshot, prepareLexical, prepareSearch, legacyRank, searchRelated } from './test-link-search.mjs';

const cases=JSON.parse(readFileSync('tests/fixtures/test-link-benchmark.json','utf8'));
const indexes=new Map(), samples={baseline:[],links:[]}, builds=[];
const now=()=>performance.now();
for(const c of cases) {
  let index=indexes.get(c.revision);
  if(!index) {
    const snapshot=loadSnapshot(c.revision);
    let t=now(); const baseline=prepareLexical(snapshot.files); const baselineMs=now()-t;
    t=now(); const links=prepareSearch(snapshot.files); const linksMs=now()-t;
    index={baseline,links}; indexes.set(c.revision,index);
    builds.push({revision:c.revision,baseline_ms:baselineMs,links_ms:linksMs});
  }
  const run={
    baseline:()=>legacyRank(index.baseline,c.query+' '+c.file).slice(0,3),
    links:()=>searchRelated(index.links,c.file,c.query,3)
  };
  run.baseline(); run.links();
  for(let i=0;i<5;i++) {
    for(const mode of (i%2?['links','baseline']:['baseline','links'])) {
      const t=now(); run[mode](); samples[mode].push(now()-t);
    }
  }
}
function summary(xs) {
  const sorted=[...xs].sort((a,b)=>a-b);
  const p=q=>Number(sorted[Math.ceil(q*sorted.length)-1].toFixed(2));
  return {count:sorted.length,p50_ms:p(.5),p95_ms:p(.95)};
}
const result={method:'one warmup, five alternating pairs per case; local in-memory queries',
  baseline:summary(samples.baseline),links:summary(samples.links),
  builds:builds.map(x=>({...x,baseline_ms:Number(x.baseline_ms.toFixed(2)),links_ms:Number(x.links_ms.toFixed(2))}))};
const out=JSON.stringify(result,null,2)+'\n';
if(process.argv[2]) writeFileSync(process.argv[2],out); else process.stdout.write(out);
