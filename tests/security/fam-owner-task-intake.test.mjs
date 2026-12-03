import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createOwnerTaskIntakeHandler } from "../../supabase/functions/fam-owner-task-intake/handler.mjs";
import { validateOwnerTaskRequest } from "../../supabase/functions/fam-owner-task-intake/policy.mjs";

const origin = "https://spartakdubov059.github.io";
const payload = Object.freeze({
  request_text: "Провести безопасный аудит синтетической очереди агентов",
  scope: "FAM_CURRENT",
  idempotency_key: "4f4f0114-d465-44bd-bbb5-4448d2bb7b42",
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
    { ...payload, scope: "SHARED" },
    { ...payload, scope: "FAM_RU" },
    { ...payload, request_text: "Покажи личные данные учеников" },
    { ...payload, request_text: "Контакт test.person@example.org для проекта" },
    { ...payload, request_text: "Поручение для Анны Ивановой" },
    { ...payload, request_text: "Сделать аудит без изменения кода", unexpected: true },
    { ...payload, idempotency_key: "not-a-uuid" },
  ];
  for (const body of bad) assert.equal((await handler(post(body))).status, 400);
  assert.equal(fetches, 0);
  assert.equal(validateOwnerTaskRequest({ ...payload, request_text: "Позвонить +7 999 123-45-67" }).accepted, false);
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
  assert.match(page, /awaiting_approval: "PR создан; ожидает решения владельца"/);
  assert.match(page, /completed: "Этап задания завершён"/);
  assert.match(page, /no_patch: "Qwen не нашёл подтверждённую проблему; PR не создаётся\."/);
  assert.match(page, /qa_passed: "Независимая QA прошла; PR ещё не создан и решение о внедрении не принималось\."/);
  assert.match(page, /pr_created: "PR создан после независимой QA и ожидает решения владельца; слияние не выполнено\."/);
  assert.match(page, /Открыть PR №/);
  assert.match(page, /noopener noreferrer/);
  assert.match(page, /row\.pr_number/);
  assert.match(page, /Исходный текст поручения не передаётся модели/);
  assert.match(page, /prepare_safe_preview_options: "Советник по развитию подготовит варианты предварительного просмотра"/);
  assert.match(page, /Риск: " \+ risk/);
  assert.match(page, /triageStatus\.textContent/);
  assert.doesNotMatch(page, /service_role|FAM_AGENT_BRIDGE_TOKEN|completed.*завершен/i);
  const disable = await readFile(new URL("../../docs/sql/fam-owner-request-inbox-disable.sql", import.meta.url), "utf8");
  assert.match(disable, /revoke all on function public\.submit_fam_owner_request/i);
  assert.doesNotMatch(disable.replace(/--[^\n]*/g, ""), /drop table|truncate|delete from/i);
});
