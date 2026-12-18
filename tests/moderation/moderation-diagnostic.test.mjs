import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { inflateSync } from "node:zlib";

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const OPENAI_SECRET = "synthetic-openai-secret-never-returned";

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertValidSyntheticPng(dataUrl) {
  assert.match(dataUrl, /^data:image\/png;base64,/);
  const encoded = dataUrl.split(",")[1];
  const bytes = Buffer.from(encoded, "base64");
  assert.equal(bytes.toString("base64"), encoded, "embedded image must use valid canonical base64");
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

  let offset = 8;
  let width = 0;
  let height = 0;
  const compressedImage = [];
  let sawEnd = false;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    assert.equal(crc32(Buffer.concat([type, data])), expectedCrc, `PNG ${type.toString()} checksum`);
    if (type.toString() === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    }
    if (type.toString() === "IDAT") compressedImage.push(data);
    offset += length + 12;
    if (type.toString() === "IEND") {
      sawEnd = true;
      break;
    }
  }
  assert.equal(sawEnd, true);
  assert.equal(offset, bytes.length);
  assert.equal(width, 96);
  assert.equal(height, 96);
  assert.equal(inflateSync(Buffer.concat(compressedImage)).length, height * (width * 3 + 1));
}

async function loadHandler({ openAiKey = OPENAI_SECRET } = {}) {
  const url = new URL("../../supabase/functions/moderation-diagnostic/index.ts", import.meta.url);
  let source = await readFile(url, "utf8");
  source = source.replace(
    "Deno.serve(async (req: Request) => {",
    "globalThis.__moderationDiagnostic = async (req: Request) => {",
  );
  source = source.replace(/\}\);\s*$/, "};");
  const js = stripTypeScriptTypes(source);
  globalThis.Deno = {
    env: { get: key => ({
      SUPABASE_URL: "https://test-project.supabase.co/",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      SUPABASE_SECRET_KEY: "sb_secret_test",
      OPENAI_API_KEY: openAiKey,
    })[key] },
  };
  await import("data:text/javascript;base64," + Buffer.from(js).toString("base64") + `#${Math.random()}`);
  assert.equal(typeof globalThis.__moderationDiagnostic, "function");
  return globalThis.__moderationDiagnostic;
}

function makeRequest({ userId = ADMIN_ID, role = "school_admin", body = "", authorization = "Bearer user-session" } = {}) {
  return new Request("https://test-project.supabase.co/functions/v1/moderation-diagnostic", {
    method: "POST",
    headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
    body: body || undefined,
  });
}

function mockBackend(t, { profileRole = "school_admin", providerStatus = 200, userId = ADMIN_ID } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "https://test-project.supabase.co/auth/v1/user") {
      assert.equal(init.method, undefined);
      assert.equal(init.headers.Authorization, "Bearer user-session");
      return Response.json({ id: userId });
    }
    if (url.startsWith("https://test-project.supabase.co/rest/v1/profiles?")) {
      assert.equal(init.method, undefined);
      assert.equal(init.headers.apikey, "sb_secret_test");
      return Response.json([{ id: userId, role: profileRole, school_id: "synthetic-school" }]);
    }
    if (url === "https://api.openai.com/v1/moderations") {
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, `Bearer ${OPENAI_SECRET}`);
      const request = JSON.parse(init.body);
      assert.equal(request.model, "omni-moderation-latest");
      if (providerStatus !== 200) return new Response("secret provider response must not be surfaced", { status: providerStatus });
      const firstText = request.input;
      if (typeof firstText === "string") {
        assert.equal(firstText, "Безопасная проверка: школьный пенал в хорошем состоянии.");
      } else {
        assert.deepEqual(firstText.map(item => item.type), ["text", "image_url"]);
        assert.equal(firstText[0].text, "Синтетическое изображение зимнего домика для диагностики.");
        assertValidSyntheticPng(firstText[1].image_url.url);
      }
      return Response.json({ results: [{ flagged: false, categories: {} }] });
    }
    throw new Error(`unexpected network request: ${url}`);
  });
  return { calls, originalFetch };
}

test("diagnostic checks only fixed synthetic text and image after authenticating a school admin", async t => {
  const handler = await loadHandler();
  const { calls } = mockBackend(t);
  const response = await handler(makeRequest());
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(result, { ok: true, checks: { text: { status: "clear" }, image: { status: "clear" } } });
  const providerCalls = calls.filter(call => call.url === "https://api.openai.com/v1/moderations");
  assert.equal(providerCalls.length, 2);
  assert.deepEqual(calls.filter(call => call.url.includes("test-project.supabase.co")).map(call => [call.method, new URL(call.url).pathname]), [
    ["GET", "/auth/v1/user"],
    ["GET", "/rest/v1/profiles"],
  ]);
  assert.ok(calls.every(call => !/storage|listings|insert|rpc/i.test(call.url)));
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /OPENAI_SECRET|base64|пенал|зимнего домика|provider response/i);
});

test("diagnostic denies missing authentication and non-admin roles before OpenAI", async t => {
  const handler = await loadHandler();
  const { calls } = mockBackend(t, { profileRole: "student", userId: STUDENT_ID });
  const missing = await handler(makeRequest({ authorization: "" }));
  assert.equal(missing.status, 401);
  const denied = await handler(makeRequest({ role: "student", userId: STUDENT_ID }));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { ok: false, error: "administrator_required" });
  assert.equal(calls.filter(call => call.url === "https://api.openai.com/v1/moderations").length, 0);
});

test("diagnostic ignores caller-supplied content by rejecting non-empty bodies", async t => {
  const handler = await loadHandler();
  const { calls } = mockBackend(t);
  const response = await handler(makeRequest({ body: JSON.stringify({ text: "override", image_url: "https://example.test/a.png", model: "gpt-5-mini" }) }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { ok: false, error: "fixed_input_only" });
  assert.equal(calls.length, 0);
});

test("diagnostic maps provider rejection to a safe code without exposing response bodies", async t => {
  const handler = await loadHandler();
  mockBackend(t, { providerStatus: 401 });
  const response = await handler(makeRequest());
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result, {
    ok: false,
    checks: {
      text: { status: "error", error: "openai_key_rejected" },
      image: { status: "error", error: "openai_key_rejected" },
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /secret provider response|synthetic-openai-secret/);
});

test("diagnostic enforces one call per admin cooldown window", async t => {
  const handler = await loadHandler();
  const { calls } = mockBackend(t);
  assert.equal((await handler(makeRequest())).status, 200);
  const providerCount = calls.filter(call => call.url === "https://api.openai.com/v1/moderations").length;
  const second = await handler(makeRequest());
  assert.equal(second.status, 429);
  assert.deepEqual(await second.json(), { ok: false, error: "diagnostic_rate_limited" });
  assert.equal(calls.filter(call => call.url === "https://api.openai.com/v1/moderations").length, providerCount);
});

test("diagnostic uses only Moderation API and documents JWT enforcement", async t => {
  const source = await readFile(new URL("../../supabase/functions/moderation-diagnostic/index.ts", import.meta.url), "utf8");
  const config = await readFile(new URL("../../supabase/config.toml", import.meta.url), "utf8");
  assert.match(source, /api\.openai\.com\/v1\/moderations/);
  assert.doesNotMatch(source, /\/v1\/(?:chat\/completions|responses)|gpt-5-mini|Deno\.env\.get\("OPENAI_API_KEY"\)[^\n]*console/i);
  assert.match(config, /\[functions\.moderation-diagnostic\]\s+verify_jwt\s*=\s*true/);
});
