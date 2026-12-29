import test from "node:test";
import assert from "node:assert/strict";
import { fetchBoundedResponse } from "../../supabase/functions/_shared/bounded-response.js";

test("reads a complete synthetic JSON response", async () => {
  const response = await fetchBoundedResponse("https://example.invalid", {}, {
    fetchImpl: async () => Response.json({ action: "pending" })
  });
  assert.deepEqual(await response.json(), { action: "pending" });
});
test("deadline includes stalled response body", async () => {
  let cancelled = false;
  const fetchImpl = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode("{")); },
    cancel() { cancelled = true; }
  }));
  await assert.rejects(fetchBoundedResponse("https://example.invalid", {}, {
    fetchImpl, timeoutMs: 30
  }), { name: "AbortError" });
  assert.equal(cancelled, true);
});
test("rejects oversized response without returning partial JSON", async () => {
  await assert.rejects(fetchBoundedResponse("https://example.invalid", {}, {
    fetchImpl: async () => new Response("123456"), maxBytes: 4
  }), RangeError);
});
test("preserves upstream error status without reading its body", async () => {
  const r = await fetchBoundedResponse("https://example.invalid", {}, {
    fetchImpl: async () => new Response("unavailable", { status: 503 })
  });
  assert.equal(r.status, 503);
});
test("honors caller cancellation before fetch", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(fetchBoundedResponse("https://example.invalid", { signal: controller.signal }, {
    fetchImpl: async () => { called = true; return new Response(); }
  }), { name: "AbortError" });
  assert.equal(called, false);
});
