import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { startIsolatedServer } from './isolated-server.mjs';
import { startTelemetry } from './inference-telemetry.mjs';

const cases = [
  { id: '274', base: '44af43186866e08174d85881aedd8e6a50203b45', fixed: '420d99d9ccb187a3bcd09a5fa1dbabe0a941e4e2',
    file: 'scripts/check-fam-domain-sync.mjs', start: 'export function isPublicAssetPath(', end: '\n}',
    tests: ['tests/security/fam-domain-sync.test.mjs','tests/security/fam-pages-release.test.mjs','tests/security/fam-domain-fallback.test.mjs'],
    excerpts: ['only shared public static assets are selected','adds core FAM files and ignores host-specific and non-public paths'],
    requirement: 'Update isPublicAssetPath to exclude school-pulse-demo.html and standalone holiday-preview pages. Allow holiday-preview/assets/ and holiday-preview/season-policy.js subject to existing guards. Preserve all other path restrictions.' },
  { id: 'fe4b1f8', base: '14be3ebeb84a71a8876c083400c6d42cf103393e', fixed: 'fe4b1f88450637423b37fd88d6b0b0ebdb1ee5d4',
    file: 'scripts/check-fam-russia-reachability.mjs', start: 'export const TARGETS = [', end: '\n];',
    tests: ['tests/security/fam-russia-reachability.test.mjs','tests/security/fam-domain-fallback.test.mjs'],
    excerpts: ['public diagnostic uses bounded approved endpoints and Russian + EU controls'],
    requirement: 'Replace the old redirect health marker target with the GitHub Pages readiness marker at https://spartakdubov059.github.io/fam-website/fam-domain-health.json. Preserve all other targets.' }
];
const root = process.cwd(), temp = process.env.RUNNER_TEMP || '/tmp';
const out = join(temp,'diagnostic-repair-evidence');
mkdirSync(out,{recursive:true});
const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:8e6,stdio:['ignore','pipe','pipe']});
const sha = s => createHash('sha256').update(s).digest('hex');
const save = (name,data) => writeFileSync(join(out,name),data);
const json = (name,data) => save(name,JSON.stringify(data,null,2)+'\n');
function section(s,c) {
  const a=s.indexOf(c.start), b=s.indexOf(c.end,a+c.start.length);
  if(a<0 || b<0 || s.indexOf(c.start,a+1)>=0) throw Error('section_missing');
  const end=b+c.end.length;
  return {before:s.slice(0,a),text:s.slice(a,end),after:s.slice(end)};
}
function excerpt(source,names) {
  return names.map(n=>{
    const a=source.indexOf('test("'+n+'"'), b=source.indexOf('\n});',a);
    if(a<0 || b<0) throw Error('test_missing');
    return source.slice(a,b+4);
  }).join('\n');
}
function replaceEdit(s,e) {
  if(typeof e?.old_text!=='string' || typeof e?.new_text!=='string' || !e.old_text ||
     e.old_text.length>12000 || e.new_text.length>12000 ||
     s.indexOf(e.old_text)<0 || s.indexOf(e.old_text)!==s.lastIndexOf(e.old_text)) throw Error('invalid_edit_anchor');
  return s.replace(e.old_text,()=>e.new_text);
}
function command(args,cwd,timeout=60000) {
  return spawnSync(process.execPath,args,{cwd,encoding:'utf8',timeout,maxBuffer:4e6,
    env:{PATH:process.env.PATH,HOME:'/tmp',TZ:'UTC'}});
}
function diagnose(tap,tests,dir) {
  const failures=[];
  for(const block of (tap||'').split(/^not ok /m).slice(1)) {
    const title=block.split('\n')[0].replace(/^\d+ - /,'');
    const file=tests.find(f=>readFileSync(join(dir,f),'utf8').includes('test("'+title+'"'));
    if(!file || !/^[A-Za-z0-9 +_.,:/-]{1,140}$/.test(title)) continue;
    const source=readFileSync(join(dir,file),'utf8').split('\n');
    const loc=block.match(new RegExp('TestContext[^\\n]*'+basename(file).replaceAll('.','\\.')+':(\\d+):\\d+'));
    const line=Number(loc?.[1]||0);
    const code=/code: 'ERR_ASSERTION'/.test(block)?'ERR_ASSERTION':'TEST_FAILURE';
    const actual=block.match(/^  actual: (true|false)$/m)?.[1];
    const expected=block.match(/^  expected: (true|false)$/m)?.[1];
    failures.push({test:title,file,code,...(actual&&expected?{actual,expected}:{}),
      ...(line>0&&line<=source.length?{line,assertion:source[line-1].trim().slice(0,250)}:{})});
  }
  return failures.slice(0,3);
}
function qa(c,dir) {
  const r=command(['--test','--test-reporter=tap',...c.tests],dir);
  const count=Number(r.stdout?.match(/^# tests (\d+)$/m)?.[1]||0);
  return {pass:r.status===0&&count>0,exit:r.status,tests:count,
    failures:diagnose(r.stdout,c.tests,dir)};
}
async function generate(telemetry,c,scope,tests,deadline,diagnostic=null) {
  const instruction='Return one JSON object with edits, an array of at most three objects with old_text and new_text. Each old_text must occur exactly once in the target section. Make the smallest necessary change. No markdown.';
  const prompt=[instruction,'Requirement: '+c.requirement,'Target: '+c.file,
    'Target section:\n'+scope.text,'Existing relevant tests:\n'+excerpt(tests,c.excerpts),
    diagnostic?'Independent QA failed. Correct only the target using this diagnostic:\n'+JSON.stringify(diagnostic):''
  ].filter(Boolean).join('\n\n');
  const remaining=Math.floor(deadline-performance.now());
  if(remaining<1000) throw Error('time_limit');
  const r=await fetch('http://127.0.0.1:8080/v1/chat/completions',{
    method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(remaining),
    body:JSON.stringify({model:'local',messages:[{role:'user',content:prompt}],temperature:0.1,top_p:0.9,max_tokens:1536,
      response_format:{type:'json_schema',json_schema:{name:'patch',strict:true,schema:{
        type:'object',additionalProperties:false,properties:{edits:{type:'array',minItems:1,maxItems:3,
          items:{type:'object',additionalProperties:false,properties:{old_text:{type:'string'},new_text:{type:'string'}},
            required:['old_text','new_text']}}},required:['edits']}}}})
  });
  if(!r.ok) throw Error('inference_http');
  let data;
  try {data=JSON.parse((await r.json()).choices[0].message.content);} catch {throw Error('invalid_json');}
  if(!Array.isArray(data.edits)||data.edits.length<1||data.edits.length>3) throw Error('invalid_edits');
  let text=scope.text;
  for(const edit of data.edits) text=replaceEdit(text,edit);
  if(text===scope.text || text.length>scope.text.length+12000 ||
     /(?:gh[pousr]_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{15,}|sk-[A-Za-z0-9_-]{20,}|-----BEGIN .*PRIVATE KEY-----)/.test(text))
    throw Error('unsafe_or_empty_edit');
  return scope.before+text+scope.after;
}
function apply(c,dir,content,label) {
  const file=join(dir,c.file);
  writeFileSync(file,content);
  const diff=execFileSync('git',['diff','--',c.file],{cwd:dir,encoding:'utf8',maxBuffer:2e6});
  const check=spawnSync('git',['diff','--check','--',c.file],{cwd:dir,stdio:'ignore'});
  if(!diff||check.status!==0) throw Error('diff_invalid');
  save(c.id+'-'+label+'.patch',diff);
  if(command(['--check',c.file],dir,10000).status!==0) throw Error('syntax_invalid');
  return sha(diff);
}
async function run(c,telemetry) {
  const started=performance.now(), dir=join(temp,'diagnostic-repair-'+c.id);
  const result={task:c.id,requests:0,correction_attempted:false,initial:null,corrected:null};
  git('worktree','add','--quiet','--detach',dir,c.base);
  const file=join(dir,c.file), original=readFileSync(file,'utf8');
  const tests=c.tests.map(path=>git('show',c.fixed+':'+path));
  // Only test files are restored from the reference revision. Model code is never copied from it.
  for(let i=0;i<c.tests.length;i++) writeFileSync(join(dir,c.tests[i]),tests[i]);
  const before=qa(c,dir);
  if(before.pass || !before.failures.length) throw Error('baseline_not_confirmed');
  result.baseline_tests=before.tests;
  const scope=section(original,c);
  let server, metrics=[];
  try {
    server=await startIsolatedServer();
    telemetry.setPid(server.pid);
    metrics=telemetry.begin();
    const deadline=performance.now()+240000;
    result.requests++;
    const initial=await generate(telemetry,c,scope,tests[0],deadline);
    result.initial_sha256=apply(c,dir,initial,'initial');
    result.initial=qa(c,dir);
    json(c.id+'-initial-diagnostic.json',result.initial);
    if(!result.initial.pass && result.initial.failures.length && performance.now()<deadline-1000) {
      result.correction_attempted=true;
      result.requests++;
      const corrected=await generate(telemetry,c,section(initial,c),tests[0],deadline,result.initial.failures);
      result.corrected_sha256=apply(c,dir,corrected,'corrected');
      result.corrected=qa(c,dir);
      json(c.id+'-corrected-qa.json',result.corrected);
    }
  } catch(e) {
    const safe=['time_limit','inference_http','invalid_json','invalid_edits','invalid_edit_anchor','unsafe_or_empty_edit',
      'syntax_invalid','diff_invalid','section_missing','test_missing'];
    result.error=safe.includes(e.message)?e.message:'experiment_interrupted';
  } finally {
    telemetry.end(); if(server) await server.stop();
  }
  result.elapsed_ms=Math.round(performance.now()-started);
  result.inference=metrics.map(({first_token_ms,elapsed_ms,timings,status})=>({first_token_ms,elapsed_ms,timings,status}));
  json(c.id+'-result.json',result);
  console.log('REPAIR_RESULT='+JSON.stringify(result));
  return result;
}
const telemetry=await startTelemetry();
try {
  const first=await run(cases[0],telemetry);
  if(first.corrected?.pass) await run(cases[1],telemetry);
  else console.log('NEW_TASK=skipped_no_verified_correction');
  json('resources.json',telemetry.resources);
  console.log('RESOURCE_SUMMARY='+JSON.stringify(telemetry.resources));
} finally {telemetry.close();}
