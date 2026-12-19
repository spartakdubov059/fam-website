import test from "node:test";
import assert from "node:assert/strict";
import transport from "../../fam-auth-network.js";
const { createAuthTransport, authErrorMessage } = transport;
const direct = "https://example.supabase.co", proxy = "https://famru.netlify.app";
const settings = () => Response.json({ external: {}, disable_signup: false });
const make = fetchImpl => createAuthTransport({ fetchImpl,
  pageOrigin: "https://spartakdubov059.github.io", supabaseUrl: direct, publishableKey: "synthetic" });

test("verified rewrite preserves query, body and headers; data stays direct", async () => {
  const calls = [];
  const fetch = make(async (url, init) => {
    calls.push([String(url), init]);
    return String(url).endsWith("/settings") ? settings() : Response.json({ ok: true });
  });
  await fetch(direct + "/auth/v1/signup?redirect_to=example", {
    method: "POST", headers: { apikey: "test" }, body: "synthetic"
  });
  assert.equal(calls[0][0], proxy + "/wave-auth/settings");
  assert.equal(calls[1][0], proxy + "/wave-auth/signup?redirect_to=example");
  assert.equal(calls[1][1].body, "synthetic");
  assert.deepEqual(calls[1][1].headers, { apikey: "test" });
  await fetch(direct + "/rest/v1/profiles");
  assert.equal(calls[2][0], direct + "/rest/v1/profiles");
  await fetch("https://other.example/auth/v1/signup");
  assert.equal(calls[3][0], "https://other.example/auth/v1/signup");
});

test("unavailable or HTML proxy falls back before mutation", async () => {
  for (const response of [() => new Response("<html></html>"), () => { throw new TypeError("offline"); }]) {
    const calls = [];
    const fetch = make(async url => {
      calls.push(String(url));
      return String(url).endsWith("/settings") ? response() : Response.json({ ok: true });
    });
    await fetch(direct + "/auth/v1/signup", { method: "POST" });
    assert.deepEqual(calls, [proxy + "/wave-auth/settings", direct + "/auth/v1/signup"]);
  }
});

test("uncertain signup is never replayed", async () => {
  const calls = [];
  const fetch = make(async url => {
    calls.push(String(url));
    if (String(url).endsWith("/settings")) return settings();
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(fetch(direct + "/auth/v1/signup", { method: "POST" }));
  assert.equal(calls.length, 2);
  assert.match(calls[1], /\/wave-auth\/signup$/);
  assert.match(authErrorMessage(new TypeError("Failed to fetch"), true), /Проверьте почту/);
});

test("errors translated without leaking server details", () => {
  assert.match(authErrorMessage({ code: "invalid_credentials" }, false), /Неверная/);
  assert.match(authErrorMessage({ code: "email_not_confirmed" }, false), /Подтвердите/);
  assert.doesNotMatch(authErrorMessage({ message: "private diagnostic" }, true), /private/);
});

test("probe timeout falls back", async () => {
  const calls = [];
  const fetch = createAuthTransport({
    pageOrigin: "https://spartakdubov059.github.io", supabaseUrl: direct,
    publishableKey: "test", probeTimeoutMs: 5,
    fetchImpl: async (url, init) => {
      calls.push(String(url));
      if (String(url).endsWith("/settings")) return new Promise((_, reject) =>
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
      return Response.json({ ok: true });
    }
  });
  await fetch(direct + "/auth/v1/signup", { method: "POST" });
  assert.equal(calls[1], direct + "/auth/v1/signup");
});
