import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { matchesImageSignature } from "../../supabase/functions/_shared/image-signature.js";

test("staged images must match their declared type", () => {
  assert.equal(matchesImageSignature(new Uint8Array([255,216,255]), "image/jpeg"), true);
  assert.equal(matchesImageSignature(new Uint8Array([137,80,78,71,13,10,26,10]), "image/png"), true);
  assert.equal(matchesImageSignature(new Uint8Array([60,115,118,103]), "image/png"), false);
  assert.equal(matchesImageSignature(new Uint8Array([255,216,255]), "image/webp"), false);
});

test("isolated submission never publishes pending content or sends private messages on failure", async t => {
  const author = "11111111-1111-4111-8111-111111111111";
  const receiver = "22222222-2222-4222-8222-222222222222";
  globalThis.Deno = {
    env: { get: key => ({
      SUPABASE_URL: "https://test.supabase.co",
      SUPABASE_ANON_KEY: "test-anon",
      SUPABASE_SERVICE_ROLE_KEY: "test-secret",
    })[key] },
    serve: handler => { globalThis.__submitTestHandler = handler; },
  };
  const url = new URL("../../supabase/functions/submit-content/index.ts", import.meta.url);
  const source = (await readFile(url, "utf8")).replace("Deno.serve(async", "globalThis.__submitTestHandler = (async");
  await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64"));
  const writes = [];
  let priorManual = null;
  let decision = { action: "pending", degraded: true, diagnostic_code: "openai_unavailable" };
  let receiverSchool = "school-a";
  t.mock.method(globalThis, "fetch", async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://test.supabase.co", "no external requests");
    const path = url.pathname;
    if (path === "/auth/v1/user") return Response.json({ id: author });
    if (path === "/rest/v1/profiles") {
      const isReceiver = url.search.includes(receiver);
      return Response.json([{ id: isReceiver ? receiver : author, school_id: isReceiver ? receiverSchool : "school-a", role: "school_admin" }]);
    }
    if (path === "/rest/v1/account_suspensions") return Response.json([]);
    if (path === "/rest/v1/rpc/consume_content_quota") return Response.json(true);
    if (path === "/functions/v1/moderate") return Response.json(decision);
    if (path === "/rest/v1/rpc/get_listing_manual_review_by_image") return Response.json(priorManual);
    if (path === "/rest/v1/rpc/enqueue_listing_manual_review") {
      writes.push({ path, body: JSON.parse(options.body) });
      priorManual = { listing_id: "33333333-3333-4333-8333-333333333333", status: "pending" };
      return Response.json({ ...priorManual, reused: false });
    }
    if (path === "/rest/v1/listings" && (!options.method || options.method === "GET")) {
      return Response.json([{ id: priorManual?.listing_id, status: priorManual?.status === "pending" ? "hidden" : "active" }]);
    }
    if (path === "/rest/v1/messages" || path === "/rest/v1/ideas") {
      if (options.method === "POST") { writes.push({ path, body: JSON.parse(options.body) }); return Response.json([{ id: "synthetic" }]); }
    }
    if (path.startsWith("/rest/v1/rpc/enqueue_avatar_image_moderation_task")) {
      writes.push({ path }); return Response.json({ queue_id: "synthetic" });
    }
    throw new Error("Unexpected request: " + path);
  });
  const send = async (payload, auth = true) => {
    const response = await globalThis.__submitTestHandler(new Request("https://test.invalid/submit", {
      method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: "Bearer synthetic" } : {}) },
      body: JSON.stringify(payload),
    }));
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await send({ kind: "listing" }, false)).status, 401);
  const photo = "https://test.supabase.co/storage/v1/object/sign/listing-images-pending/" + author + "/listing_" + author + "_test.jpg?token=test";
  const listing = await send({ kind: "listing", title: "Рюкзак", description: "Школьный рюкзак", category: "Вещи", image_url: photo });
  assert.equal(listing.body.status, "pending");
  assert.equal(writes[0].body.p_image_path, author + "/listing_" + author + "_test.jpg");
  assert.equal(writes.some(x => x.path.includes("storage")), false);
  const retryWrites = writes.length;
  const retry = await send({ kind: "listing", title: "Рюкзак", description: "Школьный рюкзак", category: "Вещи", image_url: photo });
  assert.equal(retry.body.listing.id, listing.body.listing.id);
  assert.equal(retry.body.status, "pending");
  assert.equal(writes.length, retryWrites, "retry must not create another listing or spend another quota request");
  const before = writes.length;
  assert.equal((await send({ kind: "message", body: "Привет", receiver_id: receiver })).body.status, "pending");
  assert.equal(writes.length, before);
  receiverSchool = "school-b";
  assert.equal((await send({ kind: "message", body: "Привет", receiver_id: receiver })).status, 404);
  receiverSchool = "school-a";
  decision = { action: "ok" };
  assert.equal((await send({ kind: "message", body: "Привет", receiver_id: receiver })).body.status, "approved");
  decision = { action: "reject", reason_code: "personal_contact_data" };
  const count = writes.length;
  assert.equal((await send({ kind: "idea", text: "Школьная выставка" })).body.status, "rejected");
  assert.equal(writes.length, count);
  decision = { action: "pending", degraded: true };
  assert.equal((await send({ kind: "idea", text: "Школьная выставка" })).body.status, "pending");
  const idea = writes.at(-1);
  assert.equal(idea.body.ai_status, "pending");
  const avatar = "https://test.supabase.co/storage/v1/object/sign/avatars-pending/" + author + "/avatar_" + author + "_test.jpg?token=test";
  assert.equal((await send({ kind: "avatar", image_url: avatar })).body.status, "pending");
});
