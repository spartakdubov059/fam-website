import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedRequest } from "../../supabase/functions/_shared/fam-bounded-request.mjs";

function request(chunks, headers = {}) {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
    cancel() { cancelled = true; },
  });
  return { headers: new Headers(headers), body, cancelled: () => cancelled };
}
const bytes = text => new TextEncoder().encode(text);
test("limits actual bytes even without or with false content length", async () => {
  for (const headers of [{}, { "content-length": "1" }]) {
    assert.deepEqual(await readBoundedRequest(request([bytes("аб"), bytes("в")], headers), 4),
      { ok: false, code: "request_too_large" });
  }
  assert.deepEqual(await readBoundedRequest(request([bytes("аб")]), 4), { ok: true, text: "аб" });
});
test("rejects malformed UTF-8 and declared oversize without reading", async () => {
  assert.deepEqual(await readBoundedRequest(request([Uint8Array.of(0xff)]), 4), { ok: false, code: "invalid_encoding" });
  assert.deepEqual(await readBoundedRequest(request([], { "content-length": "5000" }), 4),
    { ok: false, code: "request_too_large" });
  assert.deepEqual(await readBoundedRequest({ headers: new Headers(), body: null }, 4), { ok: true, text: "" });
});
test("stops the stream immediately when the limit is exceeded", async () => {
  let cancelled = false, pulls = 0;
  const body = new ReadableStream({
    pull(controller) { pulls++; controller.enqueue(bytes("12345")); },
    cancel() { cancelled = true; },
  });
  assert.deepEqual(await readBoundedRequest({ headers: new Headers(), body }, 4),
    { ok: false, code: "request_too_large" });
  assert.equal(cancelled, true);
  assert.ok(pulls <= 3);
});
