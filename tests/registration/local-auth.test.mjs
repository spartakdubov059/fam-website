// Requires a disposable local Supabase stack and the pinned SDK.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import transport from "../../fam-auth-network.js";
const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");
const api = process.env.API_URL, key = process.env.ANON_KEY, service = process.env.SERVICE_ROLE_KEY;
if (!api || !key || !service || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) {
  throw new Error("Only a local Supabase URL and local keys are permitted");
}
test("synthetic signup, staff verification and login through an Auth rewrite", async () => {
  let signupPosts = 0;
  const server = createServer(async (req, res) => {
    try {
      if (!req.url.startsWith("/wave-auth/")) { res.writeHead(404).end(); return; }
      if (req.method === "POST" && req.url.startsWith("/wave-auth/signup")) signupPosts++;
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const headers = { ...req.headers };
      delete headers.host;
      delete headers["content-length"];
      const upstream = await fetch(api + req.url.replace("/wave-auth/", "/auth/v1/"), {
        method: req.method, headers, ...(body.length ? { body: Buffer.concat(body) } : {})
      });
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch { res.writeHead(502).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const proxyOrigin = "http://127.0.0.1:" + server.address().port;
  try {
    for (const type of ["student", "school_staff", "parent"]) {
      const authFetch = transport.createAuthTransport({
        fetchImpl: fetch, pageOrigin: "https://spartakdubov059.github.io",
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
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
