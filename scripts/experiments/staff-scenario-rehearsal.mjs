import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coordinateInspector, findDisputes, proposeRecruitment, summarizeStaffCoverage, buildModeratorRecommendations, makeReport } from '../fam-agent-governance.mjs';
import { buildTaskLegalGuidance } from '../fam-legal-task-preflight.mjs';
import { buildLegalConsultation } from '../fam-legal-consultation.mjs';
import { buildIntegrationPlan } from '../fam-integration-coordinator.mjs';
import { buildDevelopmentAdvisor } from '../fam-development-advisor.mjs';
import { validateAgentPatch } from '../validate-local-agent-patch.mjs';
import { validateModerationSummaryResponse } from '../fam-governance-bridge.mjs';
import { containsContactData, findLocalPolicyFlag } from '../../supabase/functions/moderate/content-safety.js';

const revision='a'.repeat(40);
const signal={signal_code:'ci_workflow_failure',event_id:'github:synthetic:ci_workflow_failure',occurrences:1};
const original='export const delay = n => n * 2;';
const fixed='export const delay = n => Math.min(n * 2, 8);';
function patchFor(line,path='js/synthetic-queue.mjs') {
  return ['diff --git a/'+path+' b/'+path,'--- a/'+path,'+++ b/'+path,'@@ -1 +1 @@','-'+original,'+'+line,''].join('\n');
}
// The fixture supplies a deterministic proposal. No model or external worker runs.
function checkProposal(line,path) {
  let directory;
  try {
    const patch=patchFor(line,path);
    const validation=validateAgentPatch(patch,{risk:'low',requires_approval:false});
    // Apply the exact reviewed diff in a fresh directory before running independent tests.
    directory=mkdtempSync(join(tmpdir(),'staff-qa-'));
    const target=join(directory,path);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,original+'\n');
    const options={cwd:directory,env:{PATH:process.env.PATH||'/usr/bin:/bin'},
      encoding:'utf8',timeout:5000,maxBuffer:65536,input:patch};
    const checked=spawnSync('git',['apply','--check','-'],options);
    const applied=checked.status===0 && spawnSync('git',['apply','-'],options).status===0;
    if (!applied) return {path_valid:true,patch_applied:false,tests_passed:false,requires_owner:true};
    writeFileSync(join(directory,'qa.mjs'),
      'import assert from "node:assert/strict";\n'+
      'import { delay } from "./'+path+'";\n'+
      'assert.equal(delay(2),4); assert.equal(delay(20),8);\n');
    const result=spawnSync(process.execPath,['qa.mjs'],{...options,input:undefined});
    return {path_valid:true,patch_applied:true,tests_passed:result.status===0,
      requires_owner:validation.requires_approval};
  } catch { return {path_valid:false,patch_applied:false,tests_passed:false,requires_owner:true}; }
  finally { if(directory) rmSync(directory,{recursive:true,force:true}); }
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
  // Synthetic aggregate only. No moderation API, user records or external model.
  const moderationSummary=validateModerationSummaryResponse({ok:true,summary:{
    generated_at:'2026-12-27T06:00:00Z',total_bucket:'5_9',
    categories:[{category:'targeted_harassment',severity:'medium',count_bucket:'5_9'}],
  }});
  const moderationGuidance=buildModeratorRecommendations(moderationSummary);
  const moderationQa={
    contact_flagged:containsContactData('learner@example.invalid'),
    threat_flagged:findLocalPolicyFlag('Поступали угрозы в адрес ученика.')?.code==='serious_hate_or_threat',
    ordinary_allowed:findLocalPolicyFlag('Доклад по криптографии.')===null,
    guidance_count:moderationGuidance.length,
  };
  const snapshots=Array.from({length:6},(_,i)=>({
    report_date:'2026-12-'+String(27-i).padStart(2,'0'),
    generated_at:'2026-12-'+String(27-i).padStart(2,'0')+'T06:00:00Z',
    active_listings_band:i<3?'5_9':'10_24',
    new_listings_24h_band:i<3?'suppressed':'5_9',
    pending_council_ideas_band:i<3?'10_24':'5_9',
  }));
  const product=buildDevelopmentAdvisor(snapshots,{now:Date.parse('2026-12-27T07:00:00Z')});
  const coverage=summarizeStaffCoverage({warnings:[{code:'synthetic'}],disputes,proposals:advice,
    pullGovernance:[],queueLink:'not_configured',developmentAdvisor:product,developmentAdvisorLink:'connected',
    moderationSummary,moderationLink:'connected'});
  const report=makeReport({disputes,proposals:advice,developmentAdvisor:product,
    developmentAdvisorLink:'connected',moderationSummary,moderationLink:'connected',staffCoverage:coverage,
    now:Date.parse('2026-12-27T07:00:00Z')});
  const suppressed=summarizeStaffCoverage({moderationLink:'connected',
    moderationSummary:{...moderationSummary,total_bucket:'suppressed',categories:[]}})
    .find(role=>role.key==='moderator');
  events.push({scenario:'boss_report',roles:coverage.map(x=>({role:x.role,status:x.status})),
    conflict_groups:plan.groups.length,recruitment_proposals:advice.length,
    ru_status:ru.status,current_status:current.status,product_status:product.state,
    product_proposals:product.proposals.length,moderation_qa:moderationQa,
    suppressed_moderation_status:suppressed.status,
    report_has_moderation_guidance:report.includes('Рекомендации для Испытателя'),
    report_has_product_brief:report.includes('UX-задание:'),
    source_data:'synthetic',production_verified:false});
  return {mode:'isolated_contract_rehearsal',model_executed:false,external_queue_used:false,events};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const report=JSON.stringify(await rehearseStaff(),null,2)+'\n';
  if(process.argv[2]) writeFileSync(process.argv[2],report); else process.stdout.write(report);
}
