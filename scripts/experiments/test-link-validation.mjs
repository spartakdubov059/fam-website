import { readFileSync, writeFileSync } from 'node:fs';
import { loadSnapshot, prepareLexical, prepareSearch, legacyRank, searchRelated } from './test-link-search.mjs';

const read = p => JSON.parse(readFileSync(p,'utf8'));
const cases=read('tests/fixtures/test-link-holdout.json');
const now=()=>performance.now();
const round=n=>Number(n.toFixed(3));
function metrics(paths,expected) {
  return {first:expected.indexOf(paths[0])>=0, rank:Math.min(...expected.map(p=>paths.indexOf(p)<0?Infinity:paths.indexOf(p)+1))===Infinity?null:Math.min(...expected.map(p=>paths.indexOf(p)<0?Infinity:paths.indexOf(p)+1)),
    missed:expected.filter(p=>!paths.includes(p)), extra:paths.filter(p=>!expected.includes(p))};
}
function run(c,diagnose=false) {
  let t=now();const snapshot=loadSnapshot(c.revision);const read_ms=round(now()-t);
  const indexes={},build_ms={};
  for (const [name,fn] of Object.entries({
    lexical:()=>prepareLexical(snapshot.files),
    previous:()=>prepareSearch(snapshot.files,{constantReferences:false}),
    proposed:()=>prepareSearch(snapshot.files)
  })) {t=now();indexes[name]=fn();build_ms[name]=round(now()-t);}
  if (!snapshot.files.has(c.file)||c.expected.some(p=>!indexes.lexical.tests.includes(p))) throw Error('invalid_fixture');
  const methods={
    lexical:()=>legacyRank(indexes.lexical,c.query+' '+c.file).slice(0,3).map(x=>({path:x.path,kind:'lexical'})),
    previous:()=>searchRelated(indexes.previous,c.file,c.query,3).suggestions,
    proposed:()=>searchRelated(indexes.proposed,c.file,c.query,3).suggestions
  };
  const names=Object.keys(methods), outputs={},times={lexical:[],previous:[],proposed:[]};
  for (const name of names) outputs[name]=methods[name]();
  for(let i=0;i<5;i++) {
    for(const name of i%2?[...names].reverse():names) {
      t=now();methods[name]();times[name].push(round(now()-t));
    }
  }
  const scores=Object.fromEntries(names.map(name=>[name,metrics(outputs[name].map(x=>x.path),c.expected)]));
  const result={id:c.id,file:c.file,revision:c.revision,expected:c.expected,read_ms,build_ms,times,scores,
    suggestions:Object.fromEntries(names.map(n=>[n,outputs[n].map(({path,kind,via})=>({path,kind,via}))]))};
  if(diagnose) {
    const expected=c.expected[0];
    result.expected_evidence={previous:indexes.previous.graph.get(expected)?.edges.get(c.file)||null,
      proposed:indexes.proposed.graph.get(expected)?.edges.get(c.file)||null,
      dynamic:indexes.proposed.graph.get(expected)?.dynamic||false};
  }
  return result;
}
const rows=cases.map(c=>run(c));
const prior=read('tests/fixtures/test-link-benchmark.json').find(c=>c.id==='300');
const diagnostic=run(prior,true);
const percentile=(v,p)=>[...v].sort((a,b)=>a-b)[Math.ceil(v.length*p)-1];
const summary={};
for(const name of ['lexical','previous','proposed']) {
  const values=rows.flatMap(r=>r.times[name]),builds=rows.map(r=>r.build_ms[name]);
  summary[name]={first:rows.filter(r=>r.scores[name].first).length,
    found:rows.reduce((n,r)=>n+Number(r.scores[name].rank!==null),0),
    missed:rows.reduce((n,r)=>n+r.scores[name].missed.length,0),
    extra:rows.reduce((n,r)=>n+r.scores[name].extra.length,0),
    query_p50_ms:percentile(values,.5),query_p95_ms:percentile(values,.95),
    build_p50_ms:percentile(builds,.5)};
}
const result={method:'10 frozen holdouts, top 3, 5 alternating queries after warmup, index per snapshot',summary,diagnostic,rows};
const json=JSON.stringify(result,null,2)+'\n';
if(process.argv[2]) writeFileSync(process.argv[2],json); else process.stdout.write(json);
