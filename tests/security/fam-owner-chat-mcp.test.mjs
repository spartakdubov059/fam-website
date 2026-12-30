import "./fam-owner-request-enablement.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createOwnerChatMcpDispatcher,listOwnerChatMcpTools} from "../../supabase/functions/fam-owner-task-intake/chat-mcp-tools.mjs";
const audience="https://synthetic.invalid/mcp",id="8d9f09ef-168c-43c5-9927-6a576a06d83f",key="4f4f0114-d465-44bd-bbb5-4448d2bb7b42";
const token="Bearer synthetic-test-token-1234567890",clock=()=>1000;
const session={audience,expiresAt:2000,principalType:"owner",scopes:["fam:owner:read"]};
const make=(resolveOwnerSession)=>createOwnerChatMcpDispatcher({resolveOwnerSession,audience,clock});
const invoke=(call,name="history",args={limit:10},authorization=token)=>call({name,arguments:args,authorization});
test("MCP schemas enumerate only implemented tools and cannot be mutated",()=>{
 const a=listOwnerChatMcpTools();assert.equal(a.length,9);
 assert.equal(a.find(x=>x.name==="submit_task").annotations.readOnlyHint,false);
 assert.ok(a.find(x=>x.name==="submit_task").inputSchema.properties.command.enum.includes("add_feedback_button"));
 assert.ok(a.find(x=>x.name==="submit_task").inputSchema.properties.command.enum.includes("fix_announcements_display"));
 for(const command of ["assess_team","review_legal_scope","inspect_staff_status"])
   assert.ok(a.find(x=>x.name==="submit_task").inputSchema.properties.command.enum.includes(command));
 assert.equal(a.find(x=>x.name==="history").annotations.readOnlyHint,true);
 assert.ok(a.every(x=>x.inputSchema.additionalProperties===false));
 a.find(x=>x.name==="submit_task").inputSchema.properties.command.enum.push("deploy");
 assert.equal(listOwnerChatMcpTools().find(x=>x.name==="submit_task").inputSchema.properties.command.enum.includes("deploy"),false);
 assert.ok(!a.some(x=>["approve","deploy","merge","preview"].includes(x.name)));
});
test("missing, expired, wrong-audience or unprivileged grant cannot call queue",async()=>{
 let n=0;
 const rpc=async()=>{n++;return []};
 for(const value of [null,{...session,audience:"https://other.invalid/mcp"},{...session,expiresAt:1000},{...session,principalType:"student"},{...session,scopes:[]}]){
   assert.equal((await invoke(make(async()=>value?{...value,ownerRpc:rpc}:null))).isError,true);
 }
 assert.equal((await invoke(make(async()=>{throw Error("secret")} ),"history",{limit:10},"")).isError,true);
 const deny=await invoke(make(async()=>{throw Error("secret")}));
 assert.doesNotMatch(JSON.stringify(deny),/secret/);
 assert.equal(n,0);
});
test("read grant cannot create or change tasks and a second client uses the same scoped status",async()=>{
 let reads=0;
 const ownerRpc=async(name,p)=>{reads++;assert.equal(name,"get_fam_owner_request_triage");assert.equal(p.p_request_id,id);return [{request_id:id,triage_status:"queued",plan:{},task_id:null,task_status:null,task_result:null}];};
 const call=make(async raw=>{assert.equal(raw,token.slice(7));return {...session,ownerRpc};});
 const forbidden=await invoke(call,"submit_task",{command:"audit_accessibility",scope:"FAM_CURRENT",idempotency_key:key});
 assert.equal(forbidden.isError,true);assert.equal(reads,0);
 const a=await invoke(call,"get_task",{request_id:id});
 assert.equal(a.isError,false);assert.equal(a.structuredContent.request_id,id);
 assert.equal((await invoke(call,"get_boss_report",{request_id:id})).structuredContent.triage_status,"queued");
 assert.equal(reads,2);
});
test("authorized mutation uses only the existing RPC; extra credentials/identity in model arguments fail",async()=>{
 let writes=0;
 const call=make(async()=>({...session,scopes:["fam:owner:control"],ownerRpc:async(name,p)=>{
   writes++;assert.equal(name,"submit_fam_owner_request");assert.equal(p.p_idempotency_key,key);
   return [{request_id:id,request_status:"triage_pending",inserted:writes===1}];
 }}));
 const args={command:"audit_accessibility",scope:"FAM_CURRENT",idempotency_key:key};
 assert.equal((await invoke(call,"submit_task",{...args,authorization:token})).isError,true);
 assert.equal((await invoke(call,"submit_task",{...args,owner_id:id})).isError,true);
 assert.equal(writes,0);
 assert.equal((await invoke(call,"submit_task",args)).structuredContent.request_id,id);
 assert.equal((await invoke(call,"submit_task",args)).structuredContent.duplicate,true);
 assert.equal(writes,2);
 assert.equal((await invoke(call,"deploy",{})).isError,true);
});
