import {pathToFileURL} from 'node:url';

const marker='<!-- fam-governance-control-tower-v1 -->';
const title='FAM: контроль конфликтов, работоспособности и найма агентов';
const minute=60000;

// A scheduled workflow and a matching report timestamp are both required.
// Timestamp proximity is evidence of freshness, not proof of authorship by a run.
// Bind a published report to the exact scheduled attempt. Missing metadata stays unconfirmed.
export function scheduledReportMarker(event, id, attempt) {
  if (event !== "schedule" || !/^[1-9][0-9]{0,15}$/.test(id || "") ||
      !/^[1-9][0-9]{0,5}$/.test(attempt || "") ||
      !Number.isSafeInteger(Number(id)) || !Number.isSafeInteger(Number(attempt))) return "";
  return "<!-- fam-scheduled-run:" + id + ":" + attempt + " -->";
}

export function assessBossReport({runs,issues,repository,now=Date.now()}) {
  if(!Array.isArray(runs)||!Array.isArray(issues)||!Number.isFinite(now)||
    typeof repository!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    return 'evidence_unavailable';
  const day=new Date(now+180*minute).toISOString().slice(0,10);
  const target=Date.parse(day+'T04:00:00Z');
  if(now<target+90*minute)return 'not_due';
  const candidates=runs.filter(r=>r?.event==='schedule'&&r.head_branch==='main'&&
    r.head_repository?.full_name===repository&&r.name==='FAM agent governance'&&
    Number.isSafeInteger(r.id)&&r.id>0&&Number.isSafeInteger(r.run_attempt)&&r.run_attempt>0&&
    Number.isFinite(Date.parse(r.created_at))&&Date.parse(r.created_at)>=target&&Date.parse(r.created_at)<=now)
    .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||b.run_attempt-a.run_attempt);
  if(!candidates.length)return 'scheduled_run_missing';
  const run=candidates[0];
  // A delayed GitHub schedule can succeed hours later. Do not count it as
  // meeting the 07:00 Moscow target after the existing 90-minute grace period.
  if(Date.parse(run.created_at)>target+90*minute)return 'scheduled_run_late';
  if(run.status!=='completed'||run.conclusion!=='success')return 'scheduled_run_not_successful';
  const owner=repository.split('/')[0].toLowerCase();
  const reports=issues.filter(i=>!i?.pull_request&&i?.title===title&&typeof i.body==='string'&&
    i.body.includes(marker)&&[owner,'github-actions[bot]'].includes(String(i.user?.login||'').toLowerCase()));
  if(reports.length!==1)return 'report_missing_or_ambiguous';
  const stamp=/Отчёт на (\d{4}-\d\d-\d\d \d\d:\d\d) UTC/.exec(reports[0].body);
  const generated=stamp?Date.parse(stamp[1].replace(' ','T')+':00Z'):NaN;
  const provenance=scheduledReportMarker('schedule',String(run.id),String(run.run_attempt));
  if(!provenance)return 'report_run_unconfirmed';
  if(!reports[0].body.split('\n').includes(provenance))return 'report_run_unconfirmed';
  if(!Number.isFinite(generated)||generated<target||generated>now+5*minute||
    generated<Date.parse(run.created_at)-minute)return 'report_not_current';
  return 'observed';
}

async function main() {
  const repository=process.env.GITHUB_REPOSITORY,token=process.env.GITHUB_TOKEN;
  if(!repository||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||!token)
    throw Error('evidence_unavailable');
  const get=async path=>{
    const r=await fetch('https://api.github.com/repos/'+repository+path,{
      headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token},
      signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!r.ok)throw Error('evidence_unavailable');
    return await r.json();
  };
  const data=await get('/actions/workflows/fam-agent-governance.yml/runs?branch=main&event=schedule&per_page=20');
  const issues=[];
  for(let page=1;page<=10;page++){
    const batch=await get('/issues?state=open&per_page=100&page='+page);
    if(!Array.isArray(batch))throw Error('evidence_unavailable');
    issues.push(...batch);
    if(batch.length<100)break;
    if(page===10)throw Error('evidence_unavailable');
  }
  const state=assessBossReport({runs:data.workflow_runs,issues,repository});
  console.log('boss_schedule_'+state);
  if(state!=='observed')process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(()=>{console.error('boss_schedule_evidence_unavailable');process.exitCode=1;});
