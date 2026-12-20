import { validateOwnerTaskRequest } from "./policy.mjs";

const ALLOWED_ORIGINS = new Set([
  "https://spartakdubov059.github.io",
  "https://famru.netlify.app",
]);

function response(body, status, origin = "") {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  if (ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  if (status === 204) return new Response(null, { status, headers });
  return new Response(JSON.stringify(body), { status, headers });
}

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._~-]{20,8192})$/.exec(value);
  return match?.[1] || "";
}

async function readBoundedText(request, maxBytes) {
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, code: "request_too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, code: "invalid_encoding" };
  }
}

/** @param {{env?: Record<string, string>, fetchImpl?: typeof fetch}} [options] */
export function createOwnerTaskIntakeHandler({ env, fetchImpl = globalThis.fetch } = {}) {
  return async function handle(request) {
    const origin = request.headers.get("origin") || "";
    if (!ALLOWED_ORIGINS.has(origin)) return response({ ok: false, error: "origin_not_allowed" }, 403);
    if (request.method === "OPTIONS") return response({ ok: true }, 204, origin);
    if (request.method !== "POST") return response({ ok: false, error: "method_not_allowed" }, 405, origin);
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
      return response({ ok: false, error: "content_type_not_allowed" }, 415, origin);
    }

    const supabaseUrl = env?.SUPABASE_URL || "";
    const publicKey = env?.SUPABASE_PUBLISHABLE_KEY || env?.SUPABASE_ANON_KEY || "";
    if (!supabaseUrl || !publicKey || typeof fetchImpl !== "function") {
      return response({ ok: false, error: "intake_not_configured" }, 503, origin);
    }
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(contentLength) && contentLength > 20_000) {
      return response({ ok: false, error: "request_too_large" }, 413, origin);
    }

    const token = bearerToken(request);
    if (!token) return response({ ok: false, error: "unauthorized" }, 401, origin);

    let raw;
    try {
      const bounded = await readBoundedText(request, 20_000);
      if (!bounded.ok) {
        const status = bounded.code === "request_too_large" ? 413 : 400;
        return response({ ok: false, error: bounded.code }, status, origin);
      }
      raw = bounded.text;
    } catch {
      return response({ ok: false, error: "invalid_request" }, 400, origin);
    }

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return response({ ok: false, error: "invalid_json" }, 400, origin);
    }
    const validation = validateOwnerTaskRequest(body);
    if (!validation.accepted) return response({ ok: false, error: validation.code }, 400, origin);
    if (body.privacy_confirmed !== true) return response({ ok: false, error: "privacy_confirmation_required" }, 400, origin);

    const headers = {
      apikey: publicKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    try {
      // The JWT is passed through to PostgREST. The SQL RPC derives auth.uid()
      // from that signed token and checks the private owner allowlist; no user
      // record, email, or caller-supplied identity is read here.
      const rpcResponse = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/submit_fam_owner_request`, {
        method: "POST",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          p_idempotency_key: validation.request.idempotency_key,
          p_scope: validation.request.scope,
          p_request_text: validation.request.request_text,
        }),
      });
      if (rpcResponse.status === 401 || rpcResponse.status === 403) {
        return response({ ok: false, error: "owner_not_authorized" }, 403, origin);
      }
      if (!rpcResponse.ok) {
        // PostgREST may return 500 for SQL capacity errors. Expose only fixed
        // codes so callers can distinguish a rejected request from an outage.
        let code = "";
        try {
          const bounded = await readBoundedText(rpcResponse, 4096);
          if (bounded.ok) code = JSON.parse(bounded.text)?.code || "";
        } catch { /* An unreadable error remains a store outage. */ }
        if (code === "54000") return response({ ok: false, error: "intake_capacity_reached" }, 429, origin);
        if (code === "22023") return response({ ok: false, error: "request_conflict_or_invalid" }, 409, origin);
        return response({ ok: false, error: "request_store_unavailable" }, 503, origin);
      }
      const result = await rpcResponse.json();
      if (!Array.isArray(result) || result.length !== 1 || typeof result[0]?.request_id !== "string" ||
          result[0]?.request_status !== "triage_pending" || typeof result[0]?.inserted !== "boolean") {
        return response({ ok: false, error: "invalid_store_response" }, 502, origin);
      }
      return response({
        ok: true,
        request_id: result[0].request_id,
        status: result[0].request_status,
        duplicate: !result[0].inserted,
        execution: "not_started_boss_triage_pending",
      }, result[0].inserted ? 202 : 200, origin);
    } catch {
      return response({ ok: false, error: "intake_unavailable" }, 503, origin);
    }
  };
}
