import test from "node:test";
import assert from "node:assert/strict";
import transport from "../../fam-auth-network.js";
const { createAuthTransport, authErrorMessage } = transport;
const direct = "https://example.supabase.co", proxy = "https://famru.netlify.app";
const dp = direct + "/auth/v1/", pp = proxy + "/wave-auth/";
const settings = () => Response.json({ external: {}, disable_signup: false });
const make = (fetchImpl, options = {}) => createAuthTransport({ fetchImpl,
  pageOrigin: "https://spartakdubov059.github.io", supabaseUrl: direct,
  publishableKey: "synthetic", ...options });
const post = { method: "POST", headers: { apikey: "test", Authorization: "Bearer synthetic" }, body: "synthetic" };

test("healthy direct Auth is preferred; Netlify receives no credentials", async () => {
  const calls = [];
  const fetch = make(async (url, init) => {
    calls.push([String(url), init]);
    return String(url).endsWith("/settings") ? settings() : Response.json({ ok: true });
  });
  await fetch(dp + "signup?redirect_to=https%3A%2F%2Ffamru.netlify.app%2F", post);
  assert.deepEqual(calls.map(x => x[0]), [dp + "settings", dp + "signup?redirect_to=https%3A%2F%2Ffamru.netlify.app%2F"]);
  assert.equal(calls[1][1].body, post.body);
  assert.deepEqual(calls[1][1].headers, post.headers);
  assert.equal(calls[1][1].credentials, "omit");
  assert.equal(calls[1][1].cache, "no-store");
  assert.equal(calls[1][1].redirect, "error");
  assert.equal(calls[1][1].referrerPolicy, "no-referrer");
});

test("verified Netlify fallback preserves request body, query and headers; other APIs stay direct", async () => {
  const calls = [];
  const fetch = make(async (url, init) => {
    const u = String(url);
    calls.push([u, init]);
    if (u === dp + "settings") throw new TypeError("network offline");
    return u === pp + "settings" ? settings() : Response.json({ ok: true });
  });
  await fetch(dp + "signup?redirect_to=https%3A%2F%2Ffamru.netlify.app%2F", post);
  assert.deepEqual(calls.map(x => x[0]), [dp + "settings", pp + "settings", pp + "signup?redirect_to=https%3A%2F%2Ffamru.netlify.app%2F"]);
  assert.equal(calls[2][1].body, post.body);
  assert.deepEqual(calls[2][1].headers, post.headers);
  assert.equal(calls[2][1].redirect, "error");
  await fetch(direct + "/rest/v1/profiles");
  await fetch(dp + "admin/users", { method: "GET" });
  await fetch("https://other.example/auth/v1/signup");
  assert.deepEqual(calls.slice(3).map(x => x[0]), [direct + "/rest/v1/profiles", dp + "admin/users", "https://other.example/auth/v1/signup"]);
});

test("neither route available: no mutation is sent", async () => {
  const calls = [];
  const fetch = make(async url => {
    calls.push(String(url));
    return String(url).startsWith(dp) ? new Response("", {status:503}) : new Response("<html></html>");
  });
  await assert.rejects(fetch(dp + "signup", post), /Auth network unavailable/);
  assert.deepEqual(calls, [dp + "settings", pp + "settings"]);
});

test("uncertain mutation never replays; a subsequent read can recover through Netlify", async () => {
  const calls = [];
  const fetch = make(async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith("/settings")) return settings();
    if (u === dp + "signup") throw new TypeError("Failed to fetch");
    return Response.json({ ok: true });
  });
  await assert.rejects(fetch(dp + "signup", post));
  assert.deepEqual(calls, [dp + "settings", dp + "signup"]);
  await fetch(dp + "user");
  assert.deepEqual(calls, [dp + "settings", dp + "signup", pp + "settings", pp + "user"]);
  assert.match(authErrorMessage(new TypeError("Failed to fetch"), true), /Проверьте почту/);
});

test("a read switches both ways when the selected route fails mid-session", async () => {
  const calls = [];
  let directOffline = false, proxyOffline = false;
  const fetch = make(async url => {
    const u = String(url);
    calls.push(u);
    if ((u.startsWith(dp) && directOffline) || (u.startsWith(pp) && proxyOffline)) throw new TypeError("offline");
    return u.endsWith("/settings") ? settings() : Response.json({ ok: true });
  });
  await fetch(dp + "user");
  directOffline = true;
  await fetch(dp + "user");
  directOffline = false; proxyOffline = true;
  await fetch(dp + "user");
  assert.deepEqual(calls, [dp + "settings", dp + "user", dp + "user", pp + "settings", pp + "user", pp + "user", dp + "settings", dp + "user"]);
});

test("HTTP 503 from a signup is not retried; 429 is respected", async () => {
  for (const status of [503, 429]) {
    const calls = [];
    const fetch = make(async url => {
      calls.push(String(url));
      return String(url).endsWith("/settings") ? settings() : Response.json({}, {status});
    });
    const response = await fetch(dp + "signup", post);
    assert.equal(response.status, status);
    assert.deepEqual(calls, [dp + "settings", dp + "signup"]);
  }
});

test("probe timeout falls back before signup, not after sending it", async () => {
  const calls = [];
  const fetch = make(async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u === dp + "settings") return new Promise((_, reject) =>
      init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    return u === pp + "settings" ? settings() : Response.json({ ok: true });
  }, { probeTimeoutMs: 5 });
  await fetch(dp + "signup", post);
  assert.deepEqual(calls, [dp + "settings", pp + "settings", pp + "signup"]);
});

test("unapproved preview origin never uses the production proxy", async () => {
  const calls = [];
  const fetch = make(async url => {
    calls.push(String(url)); return Response.json({ ok: true });
  }, { pageOrigin: "https://deploy-preview-315--famru.netlify.app" });
  await fetch(dp + "user");
  assert.deepEqual(calls, [dp + "user"]);
});

test("already aborted request sends nothing", async () => {
  const calls = [];
  const fetch = make(async url => { calls.push(String(url)); return settings(); });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetch(dp + "signup", {...post, signal:controller.signal}), {name:"AbortError"});
  assert.deepEqual(calls, []);
});

test("errors translated without leaking server details", () => {
  assert.match(authErrorMessage({ code: "invalid_credentials" }, false), /Неверная/);
  assert.match(authErrorMessage({ code: "email_not_confirmed" }, false), /Подтвердите/);
  assert.doesNotMatch(authErrorMessage({ message: "private diagnostic" }, true), /private/);
});

test("stalled response body during direct probe is aborted, then signup uses proxy", async () => {
  const calls = [];
  let aborted = false;
  const fetch = make(async (url, init) => {
    const u = String(url); calls.push(u);
    if (u === dp + "settings") {
      init.signal.addEventListener("abort", () => { aborted = true; });
      return new Response(new ReadableStream({ start() {} }), {headers: {"content-type": "application/json"}});
    }
    return u === pp + "settings" ? settings() : Response.json({ok:true});
  }, {probeTimeoutMs: 20});
  await fetch(dp + "signup", post);
  assert.equal(aborted, true);
  assert.deepEqual(calls, [dp + "settings", pp + "settings", pp + "signup"]);
});

test("stalled mutation response is timed out and never replayed", async () => {
  const calls = [];
  const fetch = make(async url => {
    const u = String(url); calls.push(u);
    if (u.endsWith("/settings")) return settings();
    return new Response(new ReadableStream({start() {}}), {headers: {"content-type": "application/json"}});
  }, {timeoutMs: 20});
  await assert.rejects(fetch(dp + "signup", post), {name: "AbortError"});
  assert.deepEqual(calls, [dp + "settings", dp + "signup"]);
});

test("verification URLs and unexpected query fields never reach Netlify", async () => {
  const calls = [];
  const fetch = make(async url => {
    const u = String(url); calls.push(u);
    if (u === dp + "settings") throw new TypeError("offline");
    if (u === pp + "settings") return settings();
    return Response.json({ok:true});
  });
  await fetch(dp + "signup", post);
  await fetch(dp + "verify?token=synthetic-secret");
  await fetch(dp + "user?token=synthetic-secret");
  await fetch(dp + "signup?redirect_to=https://unexpected.example/", post);
  await fetch(dp + "token?grant_type=password", post);
  assert.deepEqual(calls, [dp + "settings", pp + "settings", pp + "signup",
    dp + "verify?token=synthetic-secret", dp + "user?token=synthetic-secret",
    dp + "signup?redirect_to=https://unexpected.example/", pp + "token?grant_type=password"]);
});

test("caller cancellation aborts body read promptly without replay", async () => {
  const calls = [];
  const controller = new AbortController();
  const fetch = make(async url => {
    const u = String(url); calls.push(u);
    if (u.endsWith("/settings")) return settings();
    setTimeout(() => controller.abort(), 5);
    return new Response(new ReadableStream({start() {}}), {headers: {"content-type": "application/json"}});
  }, {timeoutMs: 500});
  await assert.rejects(fetch(dp + "signup", {...post, signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(calls, [dp + "settings", dp + "signup"]);
});
