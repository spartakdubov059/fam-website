import { prepareSearch, legacyRank, isTest } from './test-link-search.mjs';

const stop=new Set('a an the and or to of in on for is it its with when can this that be as at by from'.split(' '));
const words=s=>(s.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[a-z0-9]+/g)||[])
  .filter(w=>w.length>1&&!stop.has(w)).map(w=>w.replace(/(?:ing|ed|s)$/,''));
const sourcePath=(p,extended)=>!isTest(p)&&((extended&&(p==='index.html'||/^supabase\/migrations\/[^/]+\.sql$/.test(p)))||
  /^(?:scripts\/|supabase\/functions\/|js\/|\.github\/workflows\/)/.test(p)&&/\.(?:[cm]?[jt]sx?|ya?ml)$/.test(p)&&!/(?:^|\/)tests?\//.test(p));

export function prepareSource(files,{extended=false}={}) {
  const docs=[];
  for(const [path,source] of files) {
    if(!sourcePath(path,extended)) continue;
    const lines=source.split('\n');
    // Bound the indexing cost of unusually large files.
    for(let i=0;i<Math.min(lines.length,4000);i+=20) {
      const tokens=words(path+' '+lines.slice(i,i+20).join(' ').slice(0,2000));
      const counts=new Map();
      for(const token of tokens) counts.set(token,(counts.get(token)||0)+1);
      docs.push({path,counts,length:tokens.length});
    }
  }
  const df=new Map();
  for(const d of docs) for(const w of d.counts.keys()) df.set(w,(df.get(w)||0)+1);
  return {docs,df,average:docs.reduce((n,d)=>n+d.length,0)/(docs.length||1)};
}
export function preparePaired(files,options={}) {
  return {...prepareSource(files,options),links:prepareSearch(files)};
}
export function rankFiles(index,query) {
  const q=[...new Set(words(query))], scores=new Map();
  for(const d of index.docs) {
    let score=0;
    for(const w of q) {
      const n=d.counts.get(w)||0, f=index.df.get(w)||0;
      if(n) score+=Math.log(1+(index.docs.length-f+0.5)/(f+0.5))*n*2.2/(n+1.2*(.25+.75*d.length/(index.average||1)));
    }
    scores.set(d.path,Math.max(scores.get(d.path)??0,score));
  }
  return [...scores].filter(([,score])=>score>0).map(([path,score])=>({path,score})).sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
}
function relation(index,test,file) {
  const graph=index.graph, entry=graph.get(test), edge=entry?.edges.get(file);
  if(edge==='import'||edge==='url') return {kind:'direct_static',weight:.4};
  for(const [via,kind] of entry?.edges||[]) {
    if(kind!=='import'&&kind!=='url') continue;
    const next=graph.get(via)?.edges.get(file);
    if(next==='import'||next==='url') return {kind:'indirect_static',weight:.15,via};
  }
  if(edge==='declared_constant_url'||edge==='constant_url'||edge==='literal')
    return {kind:'possible_reference',weight:.05};
  return {kind:'unmatched',weight:0};
}
export function suggestPairs(index,query,{distinctTests=false,evidenceOnly=false}={}) {
  const files=rankFiles(index,query).slice(0,2);
  const tests=legacyRank(index.links,query);
  const maxFile=files[0]?.score||1, maxTest=tests[0]?.score||1;
  const pairs=[];
  for(const f of files) for(const t of tests) {
    const link=relation(index.links,t.path,f.path);
    // An unlinked lexical match is a hint, never a confirmed file/test pair.
    if (evidenceOnly && !['direct_static','indirect_static'].includes(link.kind)) continue;
    // A zero-score test without a static link is not evidence for this file.
    if (t.score <= 0 && !['direct_static','indirect_static'].includes(link.kind)) continue;
    pairs.push({file:f.path,test:t.path,kind:link.kind,via:link.via||null,
      score:f.score/maxFile+t.score/maxTest+link.weight});
  }
  pairs.sort((a,b)=>b.score-a.score||a.file.localeCompare(b.file)||a.test.localeCompare(b.test));
  // An optional view reserves each slot for a different test. Never fill a
  // missing slot with a duplicate or invent a relationship.
  const selected=[];
  for(const pair of pairs) {
    if(distinctTests && selected.some(item=>item.test===pair.test)) continue;
    selected.push(pair);
    if(selected.length===2) break;
  }
  return {file_candidates:files.map(x=>x.path),baseline_tests:tests.filter(x=>x.score>0).slice(0,2).map(x=>x.path),
    pairs:selected,advisory:true};
}
