import test from "node:test";
import assert from "node:assert/strict";
import { triageOwnerRequest } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { verifyOwnerPlan } from "../../supabase/functions/fam-agent-worker/owner-plan-qa.mjs";

test("independent routing contract accepts each supported class", () => {
  for (const text of [
    "Проведи аудит доступности интерфейса", "Проверь загрузку объявлений",
    "Проверь ошибки JavaScript в браузере", "Добавь кнопку обратной связи на страницу проекта",
    "Проверь юридический регламент", "Проверь безопасность очереди", "Проверь, почему сайт не работает",
    "Оцени интерфейс платформы", "Покажи состояние штаба", "Проверь метрики очереди",
    "Сделай что-нибудь полезное", "Выгрузи список учащихся",
  ]) {
    const request={scope:"FAM_CURRENT",request_text:text};
    assert.equal(verifyOwnerPlan(triageOwnerRequest(request),request),true,text);
  }
  const invalid={scope:"FAM_RU",request_text:"Покажи состояние штаба"};
  assert.equal(verifyOwnerPlan(triageOwnerRequest(invalid),invalid),true);
});

test("rejects altered authority, executor, role, status and unrelated audit", () => {
  const request={scope:"FAM_CURRENT",request_text:"Проверь загрузку объявлений"};
  const good=triageOwnerRequest(request);
  for (const patch of [
    {lead_role:"orchestrator"}, {support_roles:[]}, {executor_task_key:"owner_code_request"},
    {executor_task_key:"audit_frontend_runtime"}, {risk:"high"}, {confidence:"low"},
    {release_authorized:true},
  ]) assert.throws(()=>verifyOwnerPlan({...good,plan:{...good.plan,...patch}},request),/owner_plan_qa_failed/);
  assert.throws(()=>verifyOwnerPlan({...good,status:"plan_ready"},request),/owner_plan_qa_failed/);
  const code={scope:"FAM_CURRENT",request_text:"Добавь кнопку обратной связи на страницу проекта"};
  const codePlan=triageOwnerRequest(code);
  assert.throws(()=>verifyOwnerPlan(codePlan,{...code,request_text:"Измени произвольный файл"}),/owner_plan_qa_failed/);
  assert.throws(()=>verifyOwnerPlan(good,{...request,scope:"FAM_RU"}),/owner_plan_qa_failed/);
});

test("clarification cannot authorize execution", () => {
  const request={scope:"FAM_CURRENT",request_text:"Сделай что-нибудь полезное"};
  const result=triageOwnerRequest(request);
  assert.throws(()=>verifyOwnerPlan({...result,plan:{...result.plan,executor_task_key:"owner_code_request"}},request),/owner_plan_qa_failed/);
});
