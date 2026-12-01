import test from "node:test";
import assert from "node:assert/strict";
import { evaluateProposalAdmission, readProposalEvidence } from "../../scripts/fam-integration-admission.mjs";
const sha="a".repeat(40), other="b".repeat(40), task="11111111-1111-4111-8111-111111111111";
const base={pulls:[],files:["index.html"],taskId:task,branch:"codex/fam-run-9",expectedBase:sha,remoteBase:sha,complete:true};
const pr=(number=1,overrides={})=>({number,head:"feature-"+number,head_sha:other,author:"reviewer",files:["docs/other.md"],body:"",...overrides});
test("new proposal targets exact main and rejects unknown evidence or nested PR bases",()=>{
  assert.equal(evaluateProposalAdmission(base).allowed,true);
  for(const patch of [{complete:false},{remoteBase:other},{targetBase:"stacked-feature"},{files:["../index.html"]}])
    assert.equal(evaluateProposalAdmission({...base,...patch}).allowed,false);
});
test("same task or run branch and overlapping paths are blocked before PR creation",()=>{
  for(const p of [pr(1,{body:"FAM task ID: `"+task+"`"}),pr(2,{head:base.branch}),pr(3,{files:["index.html"]})])
    assert.equal(evaluateProposalAdmission({...base,pulls:[p]}).allowed,false);
  assert.equal(evaluateProposalAdmission({...base,files:["assets/new.png"],pulls:[pr(4,{files:["assets"]})]}).reason,"existing_conflicting_pr");
});
test("three outstanding automated proposals block further autonomous PRs",()=>{
  const pulls=[1,2,3].map(n=>pr(n,{head:"codex/fam-run-"+n,author:"github-actions[bot]"}));
  assert.equal(evaluateProposalAdmission({...base,pulls}).reason,"automated_pr_backlog_limit");
  assert.equal(evaluateProposalAdmission({...base,pulls:pulls.slice(0,2)}).allowed,true);
});
test("changed or incomplete PR file evidence fails closed; renames include old path",()=>{
  const r="/repos/owner/repo", item={number:1,state:"open",head:{ref:"feature",sha:other},base:{sha},user:{login:"reviewer"},body:""};
  const read=path=>{
    if(path.startsWith(r+"/pulls?"))return [item];
    if(path.startsWith(r+"/pulls/1/files?"))return [{filename:"docs/new.md",previous_filename:"index.html"}];
    if(path===r+"/pulls/1")return {...item,changed_files:1};
    if(path===r+"/git/ref/heads/main")return {object:{sha}};
    throw Error("unexpected");
  };
  const evidence=readProposalEvidence(read,"owner/repo");
  assert.equal(evaluateProposalAdmission({...base,...evidence}).reason,"existing_conflicting_pr");
  assert.throws(()=>readProposalEvidence(p=>p===r+"/pulls/1"?{...item,changed_files:2}:read(p),"owner/repo"));
  assert.throws(()=>readProposalEvidence(p=>p===r+"/pulls/1"?{...item,head:{...item.head,sha}}:read(p),"owner/repo"));
});
