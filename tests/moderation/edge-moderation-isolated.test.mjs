import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

// Run the actual Edge handler in-process. No Supabase or OpenAI calls are made.
async function loadHandler() {
  const url = new URL("../../supabase/functions/moderate/index.ts", import.meta.url);
  let source = await readFile(url, "utf8");
  source = source.replace(/^import \{ serve \} from "https:[^"]+";\s*/, "");
  source = source.replace(/from "(\.\/[^"]+)"/g, (_, path) => 'from "' + new URL(path, url).href + '"');
  source = source.replace("serve(async (req: Request) => {", "globalThis.__famTestHandler = (async (req: Request) => {");
  const js = stripTypeScriptTypes(source);
  globalThis.Deno = { env: { get: key => ({
    OPENAI_API_KEY: "synthetic-key",
    SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-internal-key",
  })[key] } };
  await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  assert.equal(typeof globalThis.__famTestHandler, "function");
  return globalThis.__famTestHandler;
}

test("isolated Edge moderation handles text, images and provider failures", async t => {
  const handler = await loadHandler();
  let calls = 0;
  let provider = async () => Response.json({ results: [{ flagged: false, categories: {} }] });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === "https://test.supabase.co/rest/v1/fam_safety_incidents") return new Response(null, { status: 201 });
    assert.ok(String(url).startsWith("https://api.openai.com/"), "unexpected external request");
    calls++;
    return provider(url, options);
  });
  const send = async (payload, authorized = true) => {
    const response = await handler(new Request("https://test.invalid/moderate", {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorized ? { "x-fam-internal-key": "synthetic-internal-key" } : {}) },
      body: JSON.stringify(payload),
    }));
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await send({ text: "Школьный рюкзак" }, false)).status, 403);
  assert.equal((await send({ text: "Почта test@example.com" })).body.reason_code, "personal_contact_data");
  assert.equal(calls, 0);
  assert.equal((await send({ text: "Школьный рюкзак" })).body.action, "ok");
  const author = "11111111-1111-4111-8111-111111111111";
  const image = "https://test.supabase.co/storage/v1/object/sign/listing-images-pending/"
    + author + "/listing_" + author + "_test.jpg?token=synthetic";
  const context = { kind: "listing", sender_id: author, school_id: "school-a" };
  provider = async () => Response.json({ results: [{
    flagged: true, categories: { violence: true }, category_applied_input_types: { violence: ["image"] },
  }] });
  assert.equal((await send({ text: "Школьный рюкзак", image_url: image, context })).body.action, "pending");
  assert.equal((await send({ text: "Школьный рюкзак", image_url: "https://example.com/image.jpg", context })).body.reason_code, "invalid_listing_image");
  for (const [status, code] of [[401, "openai_key_rejected"], [429, "openai_rate_limited"], [520, "openai_unavailable"]]) {
    provider = async () => new Response("", { status });
    const result = await send({ text: "Проверка сбоя номер " + status });
    assert.equal(result.body.action, "pending");
    assert.equal(result.body.diagnostic_code, code);
  }
  provider = async () => { throw new Error("synthetic timeout"); };
  assert.equal((await send({ text: "Проверка таймаута" })).body.action, "pending");
  provider = async () => Response.json({ results: [] });
  assert.equal((await send({ text: "Проверка неполного ответа" })).body.diagnostic_code, "openai_invalid_response");
  provider = async () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ decision: "approve", reason_code: "constructive_idea" }),
  } }] });
  assert.equal((await send({ text: "Предлагаю школьную выставку", rules_only: true })).body.action, "ok");
  provider = async () => new Response("", { status: 429 });
  assert.equal((await send({ text: "Предлагаю школьный турнир", rules_only: true })).body.action, "pending");
});
