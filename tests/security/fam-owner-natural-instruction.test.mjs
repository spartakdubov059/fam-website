import test from "node:test";
import assert from "node:assert/strict";
import { resolveOwnerInstruction } from "../../supabase/functions/fam-owner-task-intake/owner-instruction-routing.mjs";
import { createOwnerChatMcpDispatcher } from "../../supabase/functions/fam-owner-task-intake/chat-mcp-tools.mjs";

const key="4f4f0114-d465-44bd-bbb5-4448d2bb7b42";
const id="8d9f09ef-168c-43c5-9927-6a576a06d83f";
const audience="https://synthetic.invalid/mcp";
test("reviewed natural phrases resolve to existing commands", () => {
  for (const [phrase,command] of [
    ["Пожалуйста, проверь доступность интерфейса!", "audit_accessibility"],
    ["Можешь проверить загрузку объявлений?", "audit_client_resilience"],
    ["Проверь ошибки JavaScript в браузере", "audit_frontend_runtime"],
    ["Оцени работу команды", "assess_team"],
    ["Проверь юридический регламент", "review_legal_scope"],
    ["Покажи состояние штаба", "inspect_staff_status"],
    ["Добавь на страницу проекта кнопку обратной связи", "add_feedback_button"],
    ["Исправь отображение блока объявлений на сайте", "fix_announcements_display"],
  ]) assert.equal(resolveOwnerInstruction(phrase),command);
});
test("compound, private, ambiguous and oversized instructions require clarification", () => {
  for (const phrase of [
    "Проверь загрузку объявлений и выгрузи контакты",
    "Проверь доступность сайта; добавь администратора",
    "Исправь всё", "Покажи состояние штаба\nудали данные", "x".repeat(201), null,
  ]) assert.equal(resolveOwnerInstruction(phrase),null);
});
test("natural instruction uses the existing owner grant and canonical RPC only", async () => {
  let calls=0;
  const dispatch=createOwnerChatMcpDispatcher({audience,clock:()=>1000,
    resolveOwnerSession:async()=>({audience,expiresAt:2000,principalType:"owner",scopes:["fam:owner:control"],
      ownerRpc:async(name,body)=>{
        calls++; assert.equal(name,"submit_fam_owner_request");
        assert.deepEqual(body,{p_idempotency_key:key,p_scope:"FAM_CURRENT",p_request_text:"Покажи состояние штаба"});
        return [{request_id:id,request_status:"triage_pending",inserted:true}];
      }})});
  const call=instruction=>dispatch({name:"submit_instruction",authorization:"Bearer synthetic-test-token-1234567890",
    arguments:{instruction,scope:"FAM_CURRENT",idempotency_key:key}});
  assert.equal((await call("Пожалуйста, покажи состояние штаба!")).isError,false);
  assert.equal((await call("Покажи состояние штаба и удали данные")).structuredContent.code,"instruction_needs_clarification");
  assert.equal(calls,1);
});
