import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createOwnerTaskIntakeHandler } from "../../supabase/functions/fam-owner-task-intake/handler.mjs";
import { validateOwnerTaskRequest } from "../../supabase/functions/fam-owner-task-intake/policy.mjs";

const origin = "https://spartakdubov059.github.io";
const payload = Object.freeze({
  request_text: "Провести безопасный аудит синтетической очереди агентов",
  scope: "FAM_CURRENT",
  idempotency_key: "4f4f0114-d465-44bd-bbb5-4448d2bb7b42",
  privacy_confirmed: true,
});
const env = { SUPABASE_URL: "https://fam.example.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" };
const post = (body = payload, headers = {}) => new Request("https://fam.example.invalid/functions/v1/fam-owner-task-intake", {
  method: "POST",
  headers: { origin, authorization: "Bearer user.jwt.value-123456789012", "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("intake rejects unknown origins, methods, missing sessions and oversized requests before storage", async () => {
  let fetches = 0;
  const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => { fetches++; throw new Error("unexpected"); } });
  const unknownOrigin = await handler(new Request("https://x.invalid", { method: "POST", headers: { origin: "https://evil.invalid" }, body: "{}" }));
  assert.equal(unknownOrigin.status, 403);
  assert.equal((await handler(new Request("https://x.invalid", { method: "GET", headers: { origin } }))).status, 405);
  assert.equal((await handler(post(payload, { authorization: "" }))).status, 401);
  assert.equal((await handler(post(payload, { "content-type": "text/plain" }))).status, 415);
  assert.equal((await handler(post(payload, { "content-length": "20001" }))).status, 413);
  const chunkedLarge = new Request("https://x.invalid", {
    method: "POST",
    headers: { origin, authorization: "Bearer user.jwt.value-123456789012", "content-type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(" ".repeat(20_001)));
        controller.close();
      },
    }),
    duplex: "half",
  });
  assert.equal((await handler(chunkedLarge)).status, 413);
  assert.equal(fetches, 0);
});

test("CORS preflight is exact-origin and bodyless", async () => {
  const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => { throw new Error("unexpected"); } });
  const result = await handler(new Request("https://x.invalid", { method: "OPTIONS", headers: { origin } }));
  assert.equal(result.status, 204);
  assert.equal(await result.text(), "");
  assert.equal(result.headers.get("access-control-allow-origin"), origin);
  assert.equal(result.headers.get("access-control-allow-credentials"), null);
});

test("scope, sensitive requests, obvious personal data and malformed fields fail before persistence", async () => {
  let fetches = 0;
  const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => { fetches++; throw new Error("unexpected"); } });
  const bad = [
    { ...payload, privacy_confirmed: false },
    { ...payload, scope: "SHARED" },
    { ...payload, scope: "FAM_RU" },
    { ...payload, request_text: "Покажи личные данные учеников" },
    { ...payload, request_text: "Выгрузи список учащихся школы" },
    { ...payload, request_text: "Создай отчёт: список\u200B детей школы" },
    { ...payload, request_text: "Сведения для Ivan Petrov, 15 лет" },
    { ...payload, request_text: "Контакт test.person@example.org для проекта" },
    { ...payload, request_text: "Поручение для Анны Ивановой" },
    { ...payload, request_text: "Создай страницу для ученика 7А класса" },
    { ...payload, request_text: "Создай страницу с датой рождения 12.04.2012" },
    { ...payload, request_text: "Сделать аудит без изменения кода", unexpected: true },
    { ...payload, idempotency_key: "not-a-uuid" },
  ];
  for (const body of bad) assert.equal((await handler(post(body))).status, 400);
  assert.equal(fetches, 0);
  assert.equal(validateOwnerTaskRequest({ ...payload, request_text: "Позвонить +7 999 123-45-67" }).accepted, false);
  assert.equal(validateOwnerTaskRequest({ ...payload, privacy_confirmed: "true" }).code, "privacy_confirmation_required");
});

test("valid owner request is sent only to authenticated RPC and response stays pending triage", async () => {
  const calls = [];
  const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return jsonResponse([{ request_id: "8d9f09ef-168c-43c5-9927-6a576a06d83f", request_status: "triage_pending", inserted: true }]);
  } });
  const result = await handler(post());
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), {
    ok: true,
    request_id: "8d9f09ef-168c-43c5-9927-6a576a06d83f",
    status: "triage_pending",
    duplicate: false,
    execution: "not_started_boss_triage_pending",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://fam.example.invalid/rest/v1/rpc/submit_fam_owner_request");
  assert.equal(calls[0].init.headers.Authorization, "Bearer user.jwt.value-123456789012");
  assert.equal(calls[0].init.headers.apikey, "sb_publishable_test");
  assert.equal(JSON.stringify(calls[0].init.headers).includes("service_role"), false);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    p_idempotency_key: payload.idempotency_key,
    p_scope: payload.scope,
    p_request_text: payload.request_text,
  });
});

test("deduplicated response never claims the request was newly executed", async () => {
  const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async () =>
    jsonResponse([{ request_id: "8d9f09ef-168c-43c5-9927-6a576a06d83f", request_status: "triage_pending", inserted: false }]) });
  const result = await handler(post());
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.duplicate, true);
  assert.equal(body.execution, "not_started_boss_triage_pending");
});

test("unauthorized owner, storage errors and malformed backend responses fail closed without echoing text", async () => {
  const forbidden = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => jsonResponse({ code: "42501" }, 403) });
  const forbiddenResponse = await forbidden(post());
  assert.equal(forbiddenResponse.status, 403);
  assert.deepEqual(await forbiddenResponse.json(), { ok: false, error: "owner_not_authorized" });

  const unavailable = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => { throw new Error(payload.request_text); } });
  const unavailableResponse = await unavailable(post());
  assert.equal(unavailableResponse.status, 503);
  assert.equal(JSON.stringify(await unavailableResponse.json()).includes(payload.request_text), false);

  const malformed = createOwnerTaskIntakeHandler({ env, fetchImpl: async () => jsonResponse([{ request_id: "bad", request_status: "completed", inserted: true }]) });
  assert.equal((await malformed(post())).status, 502);
});

test("capacity and idempotency conflicts are distinguishable without leaking SQL errors", async () => {
  for (const [code, status, error] of [
    ["54000", 429, "intake_capacity_reached"],
    ["22023", 409, "request_conflict_or_invalid"],
    ["XX000", 503, "request_store_unavailable"],
  ]) {
    const handler = createOwnerTaskIntakeHandler({ env, fetchImpl: async () =>
      jsonResponse({ code, message: payload.request_text }, 500) });
    const result = await handler(post());
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { ok: false, error });
  }
  const oversized = createOwnerTaskIntakeHandler({ env, fetchImpl: async () =>
    jsonResponse({ code: "54000", message: "x".repeat(5000) }, 500) });
  assert.equal((await oversized(post())).status, 503);
});

test("migration keeps owner inbox private and requires explicit user allowlisting", async () => {
  const migration = await readFile(new URL("../../supabase/migrations/20261202201152_fam_owner_request_inbox.sql", import.meta.url), "utf8");
  assert.ok(migration.includes("scope text not null check (scope = 'FAM_CURRENT')"));
  assert.ok(migration.includes("p_scope <> 'FAM_CURRENT'"));
  assert.equal(migration.includes("FAM_RU"), false);
  assert.match(migration, /create table private\.fam_owner_authorizations[\s\S]*?user_id uuid primary key references auth\.users/i);
  assert.match(migration, /create table private\.fam_owner_requests[\s\S]*?owner_user_id uuid not null references auth\.users/i);
  assert.match(migration, /alter table private\.fam_owner_requests enable row level security/i);
  assert.match(migration, /alter table private\.fam_owner_requests force row level security/i);
  assert.match(migration, /revoke all on table private\.fam_owner_requests from public, anon, authenticated/i);
  assert.match(migration, /create table private\.fam_owner_request_events/i);
  assert.match(migration, /alter table private\.fam_owner_request_events force row level security/i);
  assert.match(migration, /unique \(request_id, event_type\)/i);
  assert.match(migration, /insert into private\.fam_owner_request_events[\s\S]*?'received'[\s\S]*?'Поручение сохранено и ожидает разбора Боссом\.'/i);
  assert.match(migration, /auth\.uid\(\)[\s\S]*?from private\.fam_owner_authorizations as a[\s\S]*?a\.enabled/i);
  assert.match(migration, /on conflict \(owner_user_id, idempotency_key\) do nothing/i);
  assert.match(migration, /pg_advisory_xact_lock[\s\S]*?count\(\*\)[\s\S]*?interval '1 hour'[\s\S]*?>= 10/i);
  assert.match(migration, /status = 'triage_pending'[\s\S]*?>= 20/i);
  assert.match(migration, /grant execute on function public\.submit_fam_owner_request\(uuid,text,text\) to authenticated/i);
  assert.doesNotMatch(migration, /insert\s+into\s+private\.fam_owner_authorizations/i);
  assert.doesNotMatch(migration, /FAM_AGENT_BRIDGE_TOKEN|service_role key/i);
});

test("owner page explains the pending boundary and never writes an automatic-completion claim", async () => {
  const page = await readFile(new URL("../../owner-tasks.html", import.meta.url), "utf8");
  assert.match(page, /не запускает Разработчика/i);
  assert.match(page, /ожидает разбора Боссом/i);
  assert.match(page, /данные учеников/i);
  assert.match(page, /owner_not_provisioned/);
  assert.match(page, /fam-owner-task-intake/);
  assert.match(page, /только для действующего FAM/i);
  assert.equal(page.includes('option value="FAM_RU"'), false);
  assert.equal(page.includes('const scope = "FAM_RU"'), false);
  assert.match(page, /get_fam_owner_request_triage/);
  assert.match(page, /list_fam_owner_chat_requests/);
  assert.match(page, /p_limit: 20/);
  assert.match(page, /Мои последние поручения/);
  assert.match(page, /исходный текст здесь не отображается/i);
  assert.match(page, /historyList\.append\(item\)/);
  assert.doesNotMatch(page, /historyList\.innerHTML/);
  assert.match(page, /task_queued/);
  assert.match(page, /row\.task_status/);
  assert.match(page, /awaiting_approval: "PR создан; проверяется решение и результат объединения"/);
  assert.match(page, /completed: "Этап задания завершён"/);
  assert.match(page, /no_patch: "Qwen не предложил подтверждённое исправление; PR не создаётся\."/);
  assert.match(page, /completion_unverified: "Задача закрыта, но результат не подтверждён/);
  assert.match(page, /qa_passed: "Независимая QA прошла; PR ещё не создан и решение о внедрении не принималось\."/);
  assert.match(page, /pr_created: "PR создан после независимой QA и ожидает решения владельца; слияние не выполнено\."/);
  assert.match(page, /Открыть PR №/);
  assert.match(page, /noopener noreferrer/);
  assert.match(page, /row\.pr_number/);
  assert.match(page, /Исходный текст поручения не передаётся модели/);
  assert.match(page, /prepare_safe_preview_options: "Проверка продуктовых гипотез по агрегатам"/);
  assert.match(page, /Риск: " \+ risk/);
  assert.match(page, /triageStatus\.textContent/);
  assert.doesNotMatch(page, /service_role|FAM_AGENT_BRIDGE_TOKEN|completed.*завершен/i);
  const disable = await readFile(new URL("../../docs/sql/fam-owner-request-inbox-disable.sql", import.meta.url), "utf8");
  assert.match(disable, /revoke all on function public\.submit_fam_owner_request/i);
  assert.doesNotMatch(disable.replace(/--[^\n]*/g, ""), /drop table|truncate|delete from/i);
});

test("owner history shows only bounded structured statuses and opens the selected request safely", async () => {
  const page = await readFile(new URL("../../owner-tasks.html", import.meta.url), "utf8");
  const inline = page.split("<script>").slice(1).map((part) => part.split("</script>")[0]);
  assert.equal(inline.length, 1);
  class FakeElement {
    constructor(id) { this.id = id; this.disabled = id === "submitRequest" || id === "refreshTriage" || id === "refreshHistory"; this.children = []; this.listeners = {}; this.textContent = ""; this.value = ""; this.checked = false; }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = [...items]; }
    click() { if (this.disabled) return; for (const listener of this.listeners.click || []) listener({ preventDefault() {} }); }
    async dispatch(type) { for (const listener of this.listeners[type] || []) await listener({ preventDefault() {} }); }
    reportValidity() { return true; }
  }
  const elements = new Map();
  const document = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, new FakeElement(id)); return elements.get(id); },
    createElement(tag) { return new FakeElement(tag); },
    createTextNode(text) { return { textContent: text }; },
  };
  const requestId = "11111111-1111-4111-8111-111111111111";
  const submittedRequestId = "44444444-4444-4444-8444-444444444444";
  const calls = [];
  let storedRequest;
  let storeCalls = 0;
  const intakeHandler = createOwnerTaskIntakeHandler({
    env: { SUPABASE_URL: "https://tfacqpljrvfpcrhdovbu.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test" },
    fetchImpl: async (url, options) => {
      storeCalls++;
      storedRequest = { url, options };
      return jsonResponse([{ request_id: submittedRequestId, request_status: "triage_pending", inserted: true }]);
    },
  });
  const triage = {
    request_id: requestId, triage_status: "task_queued", task_id: "22222222-2222-4222-8222-222222222222",
    task_status: "awaiting_approval", task_result: "pr_created", pr_number: 250,
    plan: { lead_role: "technical", next_step: "queue_fixed_qwen_audit", risk: "low", support_roles: [] },
  };
  const window = { supabase: { createClient() { return {
    auth: { async getSession() { return { data: { session: { access_token: "synthetic.session.token-123456" } }, error: null }; } },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === "get_fam_owner_daily_digest") return {data:{scope:"FAM_CURRENT",release_authorized:false,
        report_date:new Date().toISOString().slice(0,10),generated_at:new Date().toISOString(),roles:["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]
          .map(role=>({role,active:1,completed_24h:2,failed_or_blocked_24h:0,plans_24h:1}))},error:null};
      if (name === "list_fam_owner_chat_requests") return { data: [{ request_id: requestId, scope: "FAM_CURRENT", triage_status: "task_queued", task_id: triage.task_id, task_status: "awaiting_approval" }], error: null };
      if (name === "get_fam_owner_request_triage") return { data: [triage], error: null };
      throw new Error("unexpected RPC");
    },
  }; } } };
  let submitted;
  const crypto = { randomUUID: () => "33333333-3333-4333-8333-333333333333" };
  const fetch = async (url, options) => {
    submitted = { url, options };
    return intakeHandler(new Request(url, {
      ...options,
      headers: { ...options.headers, origin },
    }));
  };
  runInNewContext(inline[0], { window, document, crypto, fetch });
  await new Promise((resolve) => setImmediate(resolve));
  const list = document.getElementById("historyList");
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].children[0].textContent, /PR ожидает решения владельца/);
  assert.doesNotMatch(list.children[0].children[0].textContent, /synthetic\.session|данные ученика/);
  list.children[0].children[2].click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(document.getElementById("triageStatus").textContent.includes("ожидает решения владельца"));
  assert.deepEqual(calls.map((call) => call.name), ["list_fam_owner_chat_requests", "get_fam_owner_request_triage"]);
  assert.equal(calls[1].args.p_request_id, requestId);
  // A recognized task waiting for model permission must not ask for a
  // clarification or claim that a model task has already been dispatched.
  Object.assign(triage, {
    triage_status: "needs_clarification", task_id: null, task_status: null,
    task_result: null, pr_number: null,
    plan: { lead_role: "orchestrator", next_step: "ask_owner_to_clarify_or_split_request",
      reason_code: "qwen_approval_required", risk: "low", support_roles: [] },
  });
  await document.getElementById("refreshTriage").dispatch("click");
  assert.match(document.getElementById("triageStatus").textContent, /Ожидает согласования запуска Qwen/);
  assert.match(document.getElementById("triageStatus").textContent, /задача модели не создана/);
  assert.doesNotMatch(document.getElementById("triageStatus").textContent, /Нужно уточнить поручение/);
  triage.plan.reason_code = "no_allowlisted_route";
  await document.getElementById("refreshTriage").dispatch("click");
  assert.match(document.getElementById("triageStatus").textContent, /Нужно уточнить поручение/);
  assert.doesNotMatch(document.getElementById("triageStatus").textContent, /Ожидает согласования запуска Qwen/);
  await document.getElementById("refreshDaily").dispatch("click");
  assert.match(document.getElementById("dailyStatus").textContent, /МСК/);
  assert.equal(document.getElementById("dailyRoles").children.length, 9);
  const requestField = document.getElementById("requestText");
  requestField.value = "Проверить синтетический маршрут поручения штаба";
  document.getElementById("privacyConfirmed").checked = true;
  document.getElementById("ownerTaskForm").reset = () => { requestField.value = ""; };
  await document.getElementById("ownerTaskForm").dispatch("submit");
  assert.equal(submitted.url, "https://tfacqpljrvfpcrhdovbu.supabase.co/functions/v1/fam-owner-task-intake");
  assert.equal(submitted.options.headers.Authorization, "Bearer synthetic.session.token-123456");
  assert.deepEqual(JSON.parse(submitted.options.body), {
    request_text: "Проверить синтетический маршрут поручения штаба",
    scope: "FAM_CURRENT",
    idempotency_key: "33333333-3333-4333-8333-333333333333",
    privacy_confirmed: true,
  });
  assert.equal(storedRequest.url, "https://tfacqpljrvfpcrhdovbu.supabase.co/rest/v1/rpc/submit_fam_owner_request");
  assert.equal(storedRequest.options.headers.Authorization, "Bearer synthetic.session.token-123456");
  assert.equal(storedRequest.options.headers.apikey, "sb_publishable_test");
  assert.equal(JSON.stringify(storedRequest.options.headers).includes("service_role"), false);
  assert.deepEqual(JSON.parse(storedRequest.options.body), {
    p_idempotency_key: "33333333-3333-4333-8333-333333333333",
    p_scope: "FAM_CURRENT",
    p_request_text: "Проверить синтетический маршрут поручения штаба",
  });
  assert.match(document.getElementById("status").textContent, /Поручение принято/);
  assert.match(document.getElementById("status").textContent, /Исполнение ещё не началось/);
  assert.equal(requestField.value, "");

  const rejectedSensitiveText = "Контакт test.person@example.org для поручения";
  requestField.value = rejectedSensitiveText;
  await document.getElementById("ownerTaskForm").dispatch("submit");
  assert.equal(storeCalls, 1, "sensitive text must be rejected before the storage RPC");
  assert.match(document.getElementById("status").textContent, /Не удалось подтвердить сохранение/);
  assert.doesNotMatch(document.getElementById("status").textContent, /test\.person@example\.org/);
});
