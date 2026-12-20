import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { startIsolatedServer } from './isolated-server.mjs';
import { startTelemetry } from './inference-telemetry.mjs';

const cases = [
  {id:'275', base:'01a9f23831856853d5a51a2ccbb3d262c3ae1ae7', fixed:'985a92198019211cbc5ab0b603da0b249528b965',
   query:'A retry of a static site deployment in the same workflow can collide with an earlier uploaded package. Find the implementation, regression test and cause.',
   file:'.github/workflows/fam-pages-production.yml', test:'GitHub Pages release is main-only and automatic after the approved merge', testFile:'tests/security/fam-pages-release.test.mjs', cause:'artifact'},
  {id:'6117880', base:'6c4f9d126e10b980243f9c0ba212d5cc2b7b952c', fixed:'6117880e571f1d61be5ea844d96ae6dd274069ce',
   query:'An advisory staff action is allowed, but its result falsely claims a bounded action was performed. Find the implementation, regression test and cause.',
   file:'scripts/fam-agent-authority.mjs', test:'each declared capability is role-specific and inspectable while runtime gates are explicit', testFile:'tests/security/fam-agent-authority.test.mjs', cause:'effect'},
  {id:'fe4b1f8', base:'14be3ebeb84a71a8876c083400c6d42cf103393e', fixed:'fe4b1f88450637423b37fd88d6b0b0ebdb1ee5d4',
   query:'Regional availability diagnostics probe an obsolete redirect health endpoint instead of the active publisher readiness marker. Find the implementation, regression test and cause.',
   file:'scripts/check-fam-russia-reachability.mjs', test:'public diagnostic uses bounded approved endpoints and Russian + EU controls', testFile:'tests/security/fam-russia-reachability.test.mjs', cause:'endpoint'},
  {id:'298', base:'6a906fabd8cce5969cca1e420580ed0d45268e59', fixed:'3eb5a48cd9d594c3767dc3bdd5c1e4d311a2ee92',
   query:'Daily control report lookup stops when the first page contains one hundred items, even though a trusted report exists on the next page. Find the implementation, regression test and cause.',
   file:'scripts/fam-agent-governance.mjs', test:'daily report reuses its issue after paginating past 100 open repository items', testFile:'tests/security/fam-agent-governance.test.mjs', cause:'pagination'},
  {id:'303', base:'9650f42af89e72a0bd3c1bd6270ff21dba1ec2ab', fixed:'303c0a99f5162e9b4e43fabd83b348ea27ccf6d0',
   query:'Network diagnostics report complete coverage even when some targets have no finished node results. Find the implementation, regression test and cause.',
   file:'scripts/check-fam-russia-reachability.mjs', test:'incomplete Russian network diagnostics never report full coverage', testFile:'tests/security/fam-russia-reachability.test.mjs', cause:'coverage'}
];
const files=['.github/workflows/fam-pages-production.yml','scripts/fam-agent-authority.mjs',
  'scripts/check-fam-russia-reachability.mjs','scripts/fam-agent-governance.mjs',
  'scripts/check-fam-domain-sync.mjs','scripts/fam-agent-bridge.mjs'];
const tests=['tests/security/fam-pages-release.test.mjs','tests/security/fam-agent-authority.test.mjs',
  'tests/security/fam-russia-reachability.test.mjs','tests/security/fam-agent-governance.test.mjs',
  'tests/security/fam-domain-sync.test.mjs','tests/security/fam-agent-bridge.test.mjs'];
const causes=[
  {id:'artifact', text:'The uploaded and deployed artifact name lacks a unique run and attempt identifier.'},
  {id:'effect', text:'The returned effect label claims an action instead of a recommendation with no execution.'},
  {id:'endpoint', text:'The readiness probe points at an obsolete endpoint instead of the active publisher.'},
  {id:'pagination', text:'The report lookup stops at the first page and never examines later pages.'},
  {id:'coverage', text:'The coverage calculation counts unfinished target results as fully checked.'}
];
const git=(rev,path)=>{
  try{return execFileSync('git',['show',rev+':'+path],{encoding:'utf8',maxBuffer:8e6,stdio:['ignore','pipe','ignore']});}
  catch{return null;}
};
function clean(s) {
  return s.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{15,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})/g,'[secret]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email]')
    .replace(/https:\/\/[a-z0-9-]+\.github\.io/gi,'https://github.io')
    .replace(/https:\/\/[a-z0-9.-]+\.supabase\.co/gi,'https://supabase.co')
    .replace(/spartakdubov059/gi,'[owner]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,'[id]');
}
const stop=new Set('a an the and or to of in on for is it its with when can this that be as at by from'.split(' '));
function words(s) {
  return (s.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[a-z0-9]+/g)||[])
    .filter(x=>x.length>1&&!stop.has(x)).map(x=>x.replace(/(?:ing|ed|s)$/,''));
}
function rank(docs,query) {
  const q=[...new Set(words(query))], bags=docs.map(d=>words(d.text)), avg=bags.reduce((n,b)=>n+b.length,0)/(bags.length||1);
  const df=new Map(q.map(w=>[w,bags.filter(b=>b.includes(w)).length]));
  return docs.map((d,i)=>{
    const b=bags[i], counts=new Map();
    for(const w of b) counts.set(w,(counts.get(w)||0)+1);
    let score=0;
    for(const w of q) {
      const n=counts.get(w)||0, f=df.get(w)||0;
      if(n) score+=Math.log(1+(docs.length-f+0.5)/(f+0.5))*n*2.2/(n+1.2*(0.25+0.75*b.length/(avg||1)));
    }
    return {...d,score};
  }).sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
}
function snippet(source,query) {
  const lines=source.split('\n'), windows=[];
  for(let i=0;i<lines.length;i+=5) windows.push({key:String(i).padStart(6,'0'),text:lines.slice(i,i+5).join('\n').slice(0,600)});
  return rank(windows,query).slice(0,2).map(x=>x.text).join('\n…\n').slice(0,900);
}
function testDocs(c) {
  const docs=[];
  for(const path of tests) {
    // Regression tests are taken from the fix revision for all candidates.
    const raw=git(c.fixed,path); if(!raw) continue;
    const matches=[...raw.matchAll(/^test\("([^"\n]+)"/gm)];
    for(let i=0;i<matches.length;i++) {
      const title=clean(matches[i][1]), body=clean(raw.slice(matches[i].index,matches[i+1]?.index??raw.length)).slice(0,500);
      docs.push({key:path+'#'+title,text:path+' '+title+' '+body, display:path+' — '+title});
    }
  }
  return docs;
}
function prepare(c) {
  const t=performance.now(), fileDocs=[];
  for(const path of files) {
    const raw=git(c.base,path); if(!raw) continue;
    const source=clean(raw);
    fileDocs.push({key:path,text:path+' '+source,display:path,excerpt:snippet(source,c.query)});
  }
  const f=rank(fileDocs,c.query).slice(0,5), testsRanked=rank(testDocs(c),c.query).slice(0,5);
  const cr=rank(causes.map(x=>({key:x.id,text:x.text,display:x.text})),c.query);
  if(!fileDocs.some(d=>d.key===c.file)||!testDocs(c).some(d=>d.key===c.testFile+'#'+c.test)||f.length<3||testsRanked.length<3)
    throw Error('fixture_invalid');
  const baseline={file:f[0].key,test:testsRanked[0].key,cause:cr[0].key};
  // Shuffle display order independently of search rank and gold labels.
  const shuffle=(arr,tag)=>[...arr].sort((a,b)=>hash(c.id+tag+a.key).localeCompare(hash(c.id+tag+b.key)));
  const options={files:shuffle(f,'f'),tests:shuffle(testsRanked,'t'),causes:shuffle(cr,'c')};
  return {baseline,options,search_ms:Math.round(performance.now()-t),recall:{
    file:f.some(x=>x.key===c.file),test:testsRanked.some(x=>x.key===c.testFile+'#'+c.test)}};
}
function hash(s){return createHash('sha256').update(s).digest('hex');}
function grade(answer,c) {
  return {file:answer.file===c.file,test:answer.test===c.testFile+'#'+c.test,cause:answer.cause===c.cause};
}
async function run(c) {
  const p=prepare(c), start=performance.now();
  const ids=(items,prefix,fn)=>items.map((x,i)=>({id:prefix+i,description:fn(x)}));
  const f=ids(p.options.files,'F',x=>x.display+'\n'+x.excerpt);
  const t=ids(p.options.tests,'T',x=>x.display+'\n'+x.text.slice(0,500));
  const k=ids(p.options.causes,'C',x=>x.display);
  const prompt='Choose the most relevant implementation, regression test and cause. Return only IDs.\n'+
    JSON.stringify({issue:c.query,files:f,tests:t,causes:k});
  let answer=null, status='invalid_response';
  try {
    const response=await fetch('http://127.0.0.1:8080/v1/chat/completions',{
      method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(120000),
      body:JSON.stringify({model:'local',messages:[{role:'user',content:prompt}],temperature:0,top_p:0.9,max_tokens:96,
        response_format:{type:'json_schema',json_schema:{name:'triage',strict:true,schema:{
          type:'object',additionalProperties:false,properties:{
            file:{type:'string',enum:f.map(x=>x.id)},test:{type:'string',enum:t.map(x=>x.id)},cause:{type:'string',enum:k.map(x=>x.id)}
          },required:['file','test','cause']}}}})
    });
    if(!response.ok) throw Error('http');
    const data=JSON.parse((await response.json()).choices[0].message.content);
    const fi=f.findIndex(x=>x.id===data.file), ti=t.findIndex(x=>x.id===data.test), ki=k.findIndex(x=>x.id===data.cause);
    if(fi>=0&&ti>=0&&ki>=0) {
      answer={file:p.options.files[fi].key,test:p.options.tests[ti].key,cause:p.options.causes[ki].key};
      status='completed';
    }
  } catch {status='interrupted_or_invalid';}
  const row={task:c.id,requests:1,search_ms:p.search_ms,model_ms:Math.round(performance.now()-start),
    recall:p.recall,baseline:grade(p.baseline,c),qwen:grade(answer||{},c),status,
    baseline_answer:p.baseline,qwen_answer:answer,gold:{file:c.file,test:c.testFile+'#'+c.test,cause:c.cause}};
  console.log('TRIAGE_RESULT='+JSON.stringify(row));
  return row;
}
const out=join(process.env.RUNNER_TEMP||'/tmp','qwen-triage-evidence');
mkdirSync(out,{recursive:true});
if(process.argv.includes('--validate')) {
  for(const c of cases) prepare(c);
  console.log('Fixtures valid');
} else {
  const telemetry=await startTelemetry(), rows=[];
  try {
    const server=await startIsolatedServer();
    try {
      telemetry.setPid(server.pid);
      const measurements=telemetry.begin();
      for(const c of cases.slice(0,3)) rows.push(await run(c));
      const useful=['file','test','cause'].filter(role=>
        rows.filter(r=>r.qwen[role]).length===3 && rows.filter(r=>r.baseline[role]).length<3);
      if(useful.length) for(const c of cases.slice(3)) rows.push(await run(c));
      const report={rule:'3/3 Qwen and strictly above search in discovery; 2/2 on holdout required',
        discovery_count:3,useful_discovery_roles:useful,holdout_run:useful.length>0,rows,
        startup_ms:server.startup_ms,requests:rows.length,retries:0,
        role_decisions:Object.fromEntries(['file','test','cause'].map(role=>[role,
          useful.includes(role)&&rows.slice(3).filter(r=>r.qwen[role]).length===2
            ? 'eligible_for_experimental_use' : 'not_confirmed'
        ])),
        inference:measurements.map(({first_token_ms,elapsed_ms,timings,status})=>({first_token_ms,elapsed_ms,timings,status})),
        resources:telemetry.resources};
      writeFileSync(join(out,'results.json'),JSON.stringify(report,null,2)+'\n');
      console.log('TRIAGE_SUMMARY='+JSON.stringify({useful,holdout:report.holdout_run,requests:rows.length}));
    } finally {telemetry.end();await server.stop();}
  } finally {telemetry.close();}
}
