import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assessBossReport, scheduledReportMarker} from '../../scripts/fam-staff-schedule-watchdog.mjs';
import {carryScheduledReportMarker} from '../../scripts/fam-agent-governance.mjs';
import {processWorkflowRunFailure} from '../../scripts/fam-inspector-workflow-failure.mjs';

const repository='example/team', now=Date.parse('2026-12-28T05:30:00Z');
const run={id:1,workflow_id:2,run_number:3,run_attempt:1,event:'schedule',
 name:'FAM agent governance',head_branch:'main',head_repository:{full_name:repository},
 created_at:'2026-12-28T04:02:00Z',status:'completed',conclusion:'success'};
const report={title:'FAM: контроль конфликтов, работоспособности и найма агентов',
 user:{login:'github-actions[bot]'},body:'<!-- fam-governance-control-tower-v1 -->\nОтчёт на 2026-12-28 04:03 UTC.\n<!-- fam-scheduled-run:1:1 -->'};
const check=(runs=[run],issues=[report],at=now)=>assessBossReport({runs,issues,repository,now:at});
test('accepts a current scheduled run and report',()=>assert.equal(check(),'observed'));
test('missing, failed and non-scheduled runs do not establish success',()=>{
 assert.equal(check([]),'scheduled_run_missing');
 assert.equal(check([{...run,event:'push'}]),'scheduled_run_missing');
 assert.equal(check([{...run,conclusion:'failure'}]),'scheduled_run_not_successful');
 assert.equal(check([{...run,status:'in_progress'}]),'scheduled_run_not_successful');
});
test('stale, duplicate and untrusted reports remain unconfirmed',()=>{
 assert.equal(check([run],[{...report,body:report.body.replace('2026-12-28','2026-12-27')}]),'report_not_current');
 assert.equal(check([run],[{...report,body:report.body.replace('run:1:1','run:1:2')}]),'report_run_unconfirmed');
 assert.equal(check([run],[{...report,body:report.body.split('\n').slice(0,2).join('\n')}]),'report_run_unconfirmed');
 assert.equal(check([run],[report,report]),'report_missing_or_ambiguous');
 assert.equal(check([run],[{...report,user:{login:'other'}}]),'report_missing_or_ambiguous');
 assert.equal(check([run],[{...report,body:report.body.replace('04:03','08:00')}]),'report_not_current');
});
test('an earlier check is explicitly not due',()=>assert.equal(check([run],[report],Date.parse('2026-12-28T03:59:00Z')),'not_due'));
test('watchdog failure never dispatches Qwen even with approval configured',async()=>{
 const failed={...run,name:'FAM staff schedule watchdog',conclusion:'failure'};
 const calls=[];
 const fetchImpl=async (url,options={})=>{
  calls.push({url,method:options.method||'GET'});
  return Response.json({workflow_runs:[failed]});
 };
 const result=await processWorkflowRunFailure({event:{action:'completed',workflow_run:failed},
  repository,githubToken:'synthetic',automaticQwenApproved:true,fetchImpl});
 assert.equal(result.status,'observed_without_dispatch');
 assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');
});

test('watchdog schedule is independent and uses read-only permissions',()=>{
 const workflow=readFileSync(new URL('../../.github/workflows/fam-staff-schedule-watchdog.yml',import.meta.url),'utf8');
 const inspector=readFileSync(new URL('../../.github/workflows/fam-inspector-workflow-failure.yml',import.meta.url),'utf8');
 assert.match(workflow,/cron: "30 5 \* \* \*"/);
 assert.doesNotMatch(workflow,/: write/);
 assert.match(inspector,/- FAM staff schedule watchdog/);
});

test('command checks GitHub responses and fails without a report',async()=>{
 const {spawnSync}=await import('node:child_process');
 const {fileURLToPath}=await import('node:url');
 const root=fileURLToPath(new URL('../../',import.meta.url));
 const mock=`
 Date.now=()=>Date.parse('2026-12-28T05:30:00Z');
 globalThis.fetch=async (url,options)=>{
   if(!String(url).startsWith('https://api.github.com/repos/example/team/')||
     options.headers.Authorization!=='Bearer synthetic')throw Error('unexpected_request');
   if(String(url).includes('/runs?'))return Response.json({workflow_runs:[${JSON.stringify(run)}]});
   if(String(url).includes('/issues?'))return Response.json(process.env.EMPTY==='1'?[]:[${JSON.stringify(report)}]);
   throw Error('unexpected_request');
 };
 `;
 const runCommand=empty=>spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),
   'scripts/fam-staff-schedule-watchdog.mjs'],{cwd:root,encoding:'utf8',
   env:{PATH:process.env.PATH,GITHUB_REPOSITORY:repository,GITHUB_TOKEN:'synthetic',EMPTY:empty}});
 const ok=runCommand('0'),missing=runCommand('1');
 assert.equal(ok.status,0);assert.match(ok.stdout,/boss_schedule_observed/);
 assert.equal(missing.status,1);assert.match(missing.stdout,/report_missing_or_ambiguous/);
 assert.doesNotMatch(ok.stdout+missing.stdout+ok.stderr+missing.stderr,/synthetic/);
});

test('only a valid scheduled attempt can be bound to a report',()=>{
 assert.equal(scheduledReportMarker('schedule','1','1'),'<!-- fam-scheduled-run:1:1 -->');
 for(const args of [['push','1','1'],['schedule','','1'],['schedule','1','0'],
   ['schedule','9999999999999999','1'],['schedule','1','1\\nextra']])
   assert.equal(scheduledReportMarker(...args),'');
});

test('ordinary updates retain only the last unambiguous scheduled publication',()=>{
 const marker='<!-- fam-scheduled-run:1:1 -->';
 const updated=carryScheduledReportMarker('Отчёт на 2026-12-28 05:00 UTC.','old\n'+marker,'push');
 assert.equal(check([run],[{...report,body:report.body.split('\n')[0]+'\n'+updated}]),'observed');
 assert.equal(carryScheduledReportMarker('new','old\n'+marker,'schedule'),'new');
 assert.equal(carryScheduledReportMarker('new','old\n'+marker+'\n'+marker,'push'),'new');
 assert.equal(carryScheduledReportMarker('new','old','push'),'new');
 assert.equal(carryScheduledReportMarker('new\n'+marker,'old\n'+marker,'push'),'new\n'+marker);
});

test('publishing an incomplete report does not carry scheduled evidence',async()=>{
 const {publishIssue}=await import('../../scripts/fam-agent-governance.mjs');
 const oldRepo=process.env.GITHUB_REPOSITORY, oldEvent=process.env.GITHUB_EVENT_NAME;
 process.env.GITHUB_REPOSITORY=repository;process.env.GITHUB_EVENT_NAME='push';
 let body;
 const issue={number:82,title:report.title,user:report.user,body:report.body};
 const fake=async (_url,options={})=>{
   if(options.method==='PATCH'){body=JSON.parse(options.body).body;return Response.json({});}
   return Response.json([issue]);
 };
 try {
   await publishIssue('ordinary report','synthetic',fake);
   assert.match(body,/fam-scheduled-run:1:1/);
   await publishIssue('incomplete report','synthetic',fake,{carryScheduled:false});
   assert.equal(body,'incomplete report');
 } finally {
   if(oldRepo===undefined)delete process.env.GITHUB_REPOSITORY;else process.env.GITHUB_REPOSITORY=oldRepo;
   if(oldEvent===undefined)delete process.env.GITHUB_EVENT_NAME;else process.env.GITHUB_EVENT_NAME=oldEvent;
 }
});

test('a successful but delayed scheduled run cannot establish timely reporting',()=>{
 const late={...run,created_at:'2026-12-28T13:08:15Z'};
 const lateReport={...report,body:report.body.replace('04:03','13:09')};
 assert.equal(check([late],[lateReport],Date.parse('2026-12-28T14:00:00Z')),'scheduled_run_late');
 const boundary={...run,created_at:'2026-12-28T05:30:00Z'};
 const boundaryReport={...report,body:report.body.replace('04:03','05:30')};
 assert.equal(check([boundary],[boundaryReport]),'observed');
});
