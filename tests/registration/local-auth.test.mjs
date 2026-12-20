// Requires a disposable local Supabase stack and the pinned SDK.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import transport from "../../fam-auth-network.js";
import {createHandler} from "../../prototypes/auth/wave-auth.mjs";
const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");
const api = process.env.API_URL, key = process.env.ANON_KEY, service = process.env.SERVICE_ROLE_KEY;
if (!api || !key || !service || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) {
  throw new Error("Only a local Supabase URL and local keys are permitted");
}
test("synthetic signup, staff verification and login through an Auth rewrite", async () => {
  let signupPosts = 0;
  let loseNextSignupResponse = false;
  // Only the validated loopback API can receive requests from the handler.
  const handler = createHandler((target, init) => {
    const url = new URL(target);
    return fetch(api + url.pathname + url.search, init);
  });
  const server = createServer(async (req, res) => {
    try {
      if (!req.url.startsWith("/wave-auth/")) { res.writeHead(404).end(); return; }
      if (req.method === "POST" && req.url.startsWith("/wave-auth/signup")) signupPosts++;
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const upstream = await handler(new Request("http://127.0.0.1" + req.url, {
        method: req.method, headers: req.headers,
        ...(["POST", "PUT"].includes(req.method) ? { body: Buffer.concat(body) } : {})
      }));
      const responseBody = Buffer.from(await upstream.arrayBuffer());
      // The upstream committed the account but the client never received its response.
      if (loseNextSignupResponse && req.method === "POST" && req.url.startsWith("/wave-auth/signup")) {
        loseNextSignupResponse = false;
        res.destroy();
        return;
      }
      const responseHeaders = Object.fromEntries(upstream.headers);
      res.writeHead(upstream.status, responseHeaders);
      res.end(responseBody);
    } catch { res.writeHead(502).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const proxyOrigin = "http://127.0.0.1:" + server.address().port;
  try {
    for (const type of ["student", "school_staff", "parent"]) {
      const authFetch = transport.createAuthTransport({
        fetchImpl: (url, init) => String(url) === api + "/auth/v1/settings"
          ? Promise.reject(new TypeError("synthetic direct outage")) : fetch(url, init),
        pageOrigin: "https://spartakdubov059.github.io",
        supabaseUrl: api, publishableKey: key, proxyOrigin
      });
      const client = createClient(api, key, {
        global: { fetch: authFetch }, auth: { persistSession: false, autoRefreshToken: false }
      });
      const email = type + "-" + crypto.randomUUID() + "@example.test";
      const password = "Synthetic-Test-Password-123!";
      const result = await client.auth.signUp({ email, password, options: { data: {
        school_id: "lyceum_3", first_name: "Тест", last_name: "Пример",
        person_type: type, class_name: type === "student" ? "8А" : null,
        staff_position: type === "school_staff" ? "Учитель" : null
      } } });
      assert.equal(result.error, null);
      assert.ok(result.data.session, "local test requires email confirmations disabled");
      const id = result.data.user.id;
      const profile = await client.from("profiles").select("*").eq("id", id).single();
      assert.equal(profile.error, null);
      assert.equal(profile.data.person_type, type);
      assert.equal(profile.data.role, "student");
      assert.equal(profile.data.staff_verification_status, type === "school_staff" ? "pending" : "not_required");
      if (type === "school_staff") {
        await client.from("profiles").update({ role: "school_admin", staff_verification_status: "approved" }).eq("id", id);
        const reread = await client.from("profiles").select("role,staff_verification_status").eq("id", id).single();
        assert.equal(reread.data.role, "student");
        assert.equal(reread.data.staff_verification_status, "pending");
      }
      await client.auth.signOut();
      const login = await client.auth.signInWithPassword({ email, password });
      assert.equal(login.error, null);
      assert.equal(login.data.user.id, id);
    }
    const admin = createClient(api, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const before = await admin.auth.admin.listUsers();
    const client = createClient(api, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const invalid = await client.auth.signUp({
      email: "invalid-" + crypto.randomUUID() + "@example.test", password: "Synthetic-Test-Password-123!",
      options: { data: { school_id: "lyceum_3", first_name: "Тест", last_name: "Пример", person_type: "school_staff" } }
    });
    assert.ok(invalid.error);
    const after = await admin.auth.admin.listUsers();
    assert.equal(after.data.users.length, before.data.users.length, "failed signup must roll back Auth user");
    assert.equal(signupPosts, 3);
    const email = "lost-response-" + crypto.randomUUID() + "@example.test";
    const password = "Synthetic-Test-Password-123!";
    const data = { school_id: "lyceum_3", first_name: "Тест", last_name: "Пример",
      person_type: "student", class_name: "8А" };
    const makeClient = () => createClient(api, key, {
      global: { fetch: transport.createAuthTransport({
        fetchImpl: (url, init) => String(url) === api + "/auth/v1/settings"
          ? Promise.reject(new TypeError("synthetic direct outage")) : fetch(url, init),
        pageOrigin: "https://spartakdubov059.github.io", supabaseUrl: api,
        publishableKey: key, proxyOrigin
      }) }, auth: { persistSession: false, autoRefreshToken: false }
    });
    const lostClient = makeClient();
    loseNextSignupResponse = true;
    const lost = await lostClient.auth.signUp({ email, password, options: { data } });
    assert.ok(lost.error, "client must report a lost response");
    assert.equal(signupPosts, 4, "no hidden signup replay after loss");
    // Simulate explicit retries from two independent tabs with the same email.
    await Promise.all([makeClient(), makeClient()].map(c =>
      c.auth.signUp({ email, password, options: { data } })));
    assert.equal(signupPosts, 6);
    const allUsers = await admin.auth.admin.listUsers();
    assert.equal(allUsers.error, null);
    const matches = allUsers.data.users.filter(user => user.email === email);
    assert.equal(matches.length, 1, "same email must have exactly one Auth account after repeated registration");
    const profiles = await admin.from("profiles").select("id").eq("id", matches[0].id);
    assert.equal(profiles.error, null);
    assert.equal(profiles.data.length, 1, "same Auth ID must have exactly one profile");
    const recovered = await makeClient().auth.signInWithPassword({ email, password });
    assert.equal(recovered.error, null);
    assert.equal(recovered.data.user.id, matches[0].id);

  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
