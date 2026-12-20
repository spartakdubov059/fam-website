const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY") ?? "";

function readDefaultKey(variable: string): string {
  const raw = Deno.env.get(variable) ?? "";
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.default === "string") return parsed.default;
  } catch {
    // Legacy values are plain strings.
  }
  return raw;
}

const SUPABASE_PUBLISHABLE_KEY =
  readDefaultKey("SUPABASE_PUBLISHABLE_KEYS") ||
  Deno.env.get("SUPABASE_ANON_KEY") ||
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ||
  "";
const SUPABASE_SECRET_KEY =
  readDefaultKey("SUPABASE_SECRET_KEYS") ||
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  Deno.env.get("SUPABASE_SECRET_KEY") ||
  "";
const LEGACY_SECRET_IS_JWT = SUPABASE_SECRET_KEY.startsWith("eyJ");

const ALLOWED_ORIGINS = new Set([
  "https://spartakdubov059.github.io",
  "https://mellifluous-profiterole-48c13b.netlify.app",
  "https://famru.netlify.app",
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODEL = "omni-moderation-latest";
const SYNTHETIC_TEXT = "Безопасная проверка: школьный пенал в хорошем состоянии.";
const SYNTHETIC_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAEoUlEQVR42u2ZTXMURRjHnw/kgbtHqyABAgkRDAYElCqvHPwIXqhSECUQlTdBFAzCVwEEUcjbvmcXLuxuOHiJT9Ok6fRMv0x37/TMbFf9DpOe/vfz9C89k90KnH7wMqIAvrjfiyiAz//sRRREQTpBp+51Iwrg1FI3ogBOLnUjCuDkH92IAjhxdyOiIArSCfrszkZEARz/vSNja2tLcXdMgChCI+jYb50IA8+KMALHbnfGECLCbCbM325XGBThuALM/9quAETEaFaGT2+1SwSKyLkiRBEaQUdvtgKCIsI2oAXmbrZyAEXkU8g7MPdLyyNEhNcFgwOf3GhagCLsgqUDogiNoCPXmwiKoBcRAThyrRnhIWeF+xEOX2uMJyjCZBocvtqoNkSEQxw+vtKoBihiFMvC7JV6uUAReZaD2Z/rxYSIKEAbcOinelhQRPAeFEAUoRE082PNLyjC+5oBgZnFmh1EhG22RMD0Yk0NitDOqTAwfblGISK2ryMMOHh5PSKAZ4Vdw4FL6zxfnr0hjJhTuiyK0GbhwMI6DwnsHDGnsFkUYZ2FqYU1Bs6m8IOGFCGLIrzXhamLa4z3AW7QkDyzRERedWH/D2sMFuAHDRlFFkUEqctTCEH0ZVmcX8wOQfu+X2WwAD9oyMT8GUSdRRGp4y51U7O0GbusAOy7sMp4H+AGDaE9UYiILFmXunyW74EI8lEX9l5YpbDZFDauAEWwrNAcxWQRi7rJrEV1w7ow+d0KRQiwcQRF8D8mkbVI0WZldbXkUBcmz69QcBJ7WZLA9rgJ6kbftSvP7mjUuKh1xUx1YQIrvUUIsHETTARRvpr9yB3DWtqeFfvFs0IvYOLcCkUMbI+bYC7IxVTWEtqe+YdGNg32fLuMCHYo9JYWxWvSlya7xfkmUUSyZ5P9Bhak1ZR1KfJopAlK7dlI0O5vlpHUAL2lxV1QqiZzETK0PZvsF2qv3iCpAXpLiy9B1iJkaHs22S+sv9xEUgP0lpZk0OIFjCK8/IGz7lm237wF+RKRn6A1yWwK3lWTmspBhAzrnmX7dRXEf/hWnKD/nn0tQ7vnTNkRCOopA71NCopg1zyyExRSUFqf2p6F/TJgdWdAOBF4V00BBdn1LNsvZA2MjyA8K0SQYjay0ttUIEuFFZS1Z/6hSc7XCepuKiioIEm3KELRs2y/oFZgR0BBTIQvYLk79E4+glI/annfSwkEoQjzrH9BLzaG3rETRE/Eh7s+4Mkq1/teAggSToQwc4wE2X0dSwrKhH9BzzeGjqAIYcTl26ajIPftCMDzztAQIsJsZkhBxtsxBP7tDAVQRHIwEwEFOXaeBLyvWCVBeFaiIM1DA/+0B94JKEjdGIrIupdqCrIQIRX0rD3wTm6Ckh+1vO+lHILMP3OOQFBr4B1rOyjC8RHzvhf4uzXwjsu/CR0Fed/LSAQxUMRI188BeNoauIMivKxTQOBpc2AOEZFlfgWAKEIj6EmzH1EQBb0DH5p0QX81+mMFisg0H6KIigvyJUIq6HGjXwpQRJC68LjeLxRERJH6gUf1fhBQRKjSmYAoIidBZRchFfSw9joTKCJrpNT8DzqXfr0fFPSTAAAAAElFTkSuQmCC";
const ADMIN_COOLDOWN_MS = 60_000;
const lastRunByAdmin = new Map<string, number>();

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function jsonResponse(body: Record<string, unknown>, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}

function errorResponse(code: string, status: number, headers: Record<string, string>): Response {
  return jsonResponse({ ok: false, error: code }, status, headers);
}

function serviceHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: SUPABASE_SECRET_KEY,
    "Content-Type": "application/json",
  };
  if (LEGACY_SECRET_IS_JWT) headers.Authorization = `Bearer ${SUPABASE_SECRET_KEY}`;
  return headers;
}

async function checkOpenAi(input: string | Array<Record<string, unknown>>): Promise<Record<string, unknown>> {
  if (!OPENAI_API_KEY) return { status: "error", error: "openai_key_missing" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model: MODEL, input }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = response.status === 401 || response.status === 403
        ? "openai_key_rejected"
        : response.status === 429
          ? "openai_rate_limited"
          : response.status === 400
            ? "openai_bad_request"
            : "openai_unavailable";
      return { status: "error", error };
    }
    const payload = await response.json().catch(() => null);
    const result = Array.isArray(payload?.results) ? payload.results[0] : null;
    if (!result || typeof result.flagged !== "boolean") return { status: "error", error: "openai_invalid_response" };
    return { status: result.flagged ? "flagged" : "clear" };
  } catch (error) {
    return {
      status: "error",
      error: error instanceof Error && error.name === "AbortError" ? "openai_timeout" : "openai_unavailable",
    };
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const headers = corsHeaders(origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return errorResponse("origin_not_allowed", 403, headers);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return errorResponse("method_not_allowed", 405, headers);

  // This is a fixed diagnostic. Callers cannot supply content, URLs, model names, or options.
  if (req.body) {
    const reader = req.body.getReader();
    const firstChunk = await reader.read().catch(() => ({ done: false, value: new Uint8Array([1]) }));
    await reader.cancel().catch(() => undefined);
    if (!firstChunk.done && firstChunk.value?.byteLength) return errorResponse("fixed_input_only", 400, headers);
  }

  const authorization = req.headers.get("authorization") ?? "";
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return errorResponse("authentication_required", 401, headers);
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !SUPABASE_SECRET_KEY) {
    return errorResponse("diagnostic_not_configured", 503, headers);
  }

  const authController = new AbortController();
  const authTimeout = setTimeout(() => authController.abort(), 5_000);
  let userId = "";
  try {
    const authResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: authorization },
      signal: authController.signal,
    });
    if (!authResponse.ok) return errorResponse("authentication_required", 401, headers);
    const user = await authResponse.json().catch(() => null);
    userId = typeof user?.id === "string" ? user.id : "";
    if (!UUID_RE.test(userId)) return errorResponse("authentication_required", 401, headers);
  } catch {
    return errorResponse("authentication_unavailable", 503, headers);
  } finally {
    clearTimeout(authTimeout);
  }

  const profileController = new AbortController();
  const profileTimeout = setTimeout(() => profileController.abort(), 5_000);
  let profile: any = null;
  try {
    const profileUrl = `${SUPABASE_URL}/rest/v1/profiles?select=id,role,school_id&id=eq.${encodeURIComponent(userId)}&limit=1`;
    const profileResponse = await fetch(profileUrl, {
      headers: serviceHeaders(),
      signal: profileController.signal,
    });
    if (!profileResponse.ok) return errorResponse("admin_check_unavailable", 503, headers);
    const rows = await profileResponse.json().catch(() => null);
    profile = Array.isArray(rows) ? rows[0] : null;
  } catch {
    return errorResponse("admin_check_unavailable", 503, headers);
  } finally {
    clearTimeout(profileTimeout);
  }
  if (!profile || profile.id !== userId || profile.role !== "school_admin" || typeof profile.school_id !== "string" || !profile.school_id) {
    return errorResponse("administrator_required", 403, headers);
  }

  const now = Date.now();
  const lastRun = lastRunByAdmin.get(userId) ?? 0;
  if (now - lastRun < ADMIN_COOLDOWN_MS) return errorResponse("diagnostic_rate_limited", 429, headers);
  lastRunByAdmin.set(userId, now);
  if (lastRunByAdmin.size > 200) {
    for (const [id, timestamp] of lastRunByAdmin) {
      if (now - timestamp >= ADMIN_COOLDOWN_MS) lastRunByAdmin.delete(id);
    }
  }

  const [text, image] = await Promise.all([
    checkOpenAi(SYNTHETIC_TEXT),
    checkOpenAi([
      { type: "text", text: "Синтетическое изображение зимнего домика для диагностики." },
      { type: "image_url", image_url: { url: SYNTHETIC_IMAGE } },
    ]),
  ]);
  const ok = text.status !== "error" && image.status !== "error";
  return jsonResponse({ ok, checks: { text, image } }, 200, headers);
});
