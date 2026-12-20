import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { coordinateInspector, findDisputes, proposeRecruitment, summarizeStaffCoverage } from '../fam-agent-governance.mjs';
import { buildTaskLegalGuidance } from '../fam-legal-task-preflight.mjs';
import { buildLegalConsultation } from '../fam-legal-consultation.mjs';
import { buildIntegrationPlan } from '../fam-integration-coordinator.mjs';
import { buildDevelopmentAdvisor } from '../fam-development-advisor.mjs';
import { validateAgentPatch } from '../validate-local-agent-patch.mjs';

const revision='a'.repeat(40);
const signal={signal_code:'ci_workflow_failure',event_id:'github:synthetic:ci_workflow_failure',occurrences:1};
const original='export const delay = n => n * 2;';
const fixed='export const delay = n => Math.min(n * 2, 8);';
function patchFor(line,path='js/synthetic-queue.mjs') {
  return ['diff --git a/'+path+' b/'+path,'--- a/'+path,'+++ b/'+path,'@@ -1 +1 @@','-'+original,'+'+line,''].join('\n');
}
// The fixture supplies a deterministic proposal. No model or external worker runs.
function checkProposal(line,path) {
  try {
    const validation=validateAgentPatch(patchFor(line,path),{risk:'low',requires_approval:false});
    // A separate process executes only this hard-coded synthetic fixture.
    const code=line+'\nimport assert from "node:assert/strict";\nassert.equal(delay(2),4); assert.equal(delay(20),8);';
    const result=spawnSync(process.execPath,['--input-type=module','-e',code],{
      env:{PATH:process.env.PATH||'/usr/bin:/bin'},encoding:'utf8',timeout:5000,maxBuffer:65536
    });
    return {path_valid:true,tests_passed:result.status===0,requires_owner:validation.requires_approval};
  } catch { return {path_valid:false,tests_passed:false,requires_owner:true}; }
}
export async function rehearseStaff() {
  const events=[],seen=new Set();let dispatches=0;
  const enqueue=async ({eventId})=>{
    if(seen.has(eventId)) return {task_created:false,reason:'duplicate_event'};
    seen.add(eventId);return {task_created:true,reason:'queued'};
  };
  const options={bridgeUrl:'https://synthetic.invalid',bridgeToken:'synthetic-only',signal,
    enqueue,reserve:async()=>true,dispatch:async()=>{dispatches++;}};
  const first=await coordinateInspector(options);
  const duplicate=await coordinateInspector({...options,reserve:async()=>false});
  events.push({scenario:'confirmed_signal',first,duplicate,dispatches,queue_entries:seen.size,
    dispatch_is_simulated:true});
  const legal=buildTaskLegalGuidance({taskKey:'audit_agent_infrastructure',revision});
  const qaGood=checkProposal(fixed,'js/synthetic-queue.mjs');
  const qaBad=checkProposal(original,'js/synthetic-queue.mjs');
  const qaForbidden=checkProposal(fixed,'supabase/migrations/forbidden.sql');
  events.push({scenario:'bounded_fix',legal_status:legal.status,legal_release_authority:legal.release_authority,
    proposal_origin:'deterministic_fixture_not_qwen',qa:qaGood,owner_approved:false,merged:false});
  events.push({scenario:'bad_fix',qa:qaBad,forbidden:qaForbidden,merged:false});
  const disputes=findDisputes([{number:1,files:['js/synthetic-queue.mjs']},
    {number:2,files:['js/synthetic-queue.mjs']}]);
  const plan=buildIntegrationPlan({pulls:[{number:1,draft:true},{number:2,draft:true}],disputes});
  const advice=proposeRecruitment({warnings:[{code:'repeated_failures',count:3}]});
  const ru=buildLegalConsultation({scope:'FAM_RU',branch:'codex/synthetic',revision});
  const current=buildLegalConsultation({scope:'FAM_CURRENT',branch:'codex/synthetic',revision,changedFiles:['docs/example.md']});
  const product=buildDevelopmentAdvisor([]);
  const coverage=summarizeStaffCoverage({warnings:[{code:'synthetic'}],disputes,proposals:advice,
    pullGovernance:[],queueLink:'not_configured',developmentAdvisor:product});
  events.push({scenario:'boss_report',roles:coverage.map(x=>({role:x.role,status:x.status})),
    conflict_groups:plan.groups.length,recruitment_proposals:advice.length,
    ru_status:ru.status,current_status:current.status,product_status:product.state,
    source_data:'synthetic',production_verified:false});
  return {mode:'isolated_contract_rehearsal',model_executed:false,external_queue_used:false,events};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const report=JSON.stringify(await rehearseStaff(),null,2)+'\n';
  if(process.argv[2]) writeFileSync(process.argv[2],report); else process.stdout.write(report);
}
