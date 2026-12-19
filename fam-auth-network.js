/* Authentication transport for the static Волна application. */
(function (root) {
  "use strict";
  function createAuthTransport({ fetchImpl, pageOrigin, supabaseUrl, publishableKey,
    proxyOrigin = "https://famru.netlify.app", probeTimeoutMs = 4000, timeoutMs = 25000,
    routeTtlMs = 60000 }) {
    const direct = new URL("/auth/v1/", supabaseUrl);
    const proxy = new URL("/wave-auth/", proxyOrigin);
    const proxyPaths = new Set(["settings", "signup", "token", "user", "logout", "verify", "recover", "resend", "otp"]);
    const eligible = pageOrigin === "https://spartakdubov059.github.io" || pageOrigin === proxy.origin;
    let selected = null, expires = 0, selection = null, failed = null;
    async function boundedFetch(input, init = {}, limit = timeoutMs) {
      const controller = new AbortController();
      const signal = init.signal || (typeof Request !== "undefined" && input instanceof Request ? input.signal : null);
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, limit);
      try {
        return await fetchImpl(input, { ...init, signal: controller.signal,
          credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    const originalSignal = (input, init) => init?.signal ||
      (typeof Request !== "undefined" && input instanceof Request ? input.signal : null);
    async function probe(route) {
      try {
        const response = await boundedFetch(new URL("settings", route).href, {
          method: "GET", headers: { apikey: publishableKey }
        }, probeTimeoutMs);
        if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return false;
        const settings = await response.json();
        return !!(settings && typeof settings.external === "object" && settings.external !== null &&
          typeof settings.disable_signup === "boolean");
      } catch (_) { return false; }
    }
    async function choose() {
      if (!eligible) return direct;
      if (selected && expires > Date.now()) return selected;
      if (!selection) {
        selection = (async () => {
          const order = failed === direct ? [proxy, direct] : [direct, proxy];
          for (const route of order) {
            if (await probe(route)) {
              selected = route;
              expires = Date.now() + routeTtlMs;
              failed = null;
              return route;
            }
          }
          throw new TypeError("Auth network unavailable");
        })().finally(() => { selection = null; });
      }
      return selection;
    }
    function invalidate(route) {
      if (selected === route) {
        selected = null;
        expires = 0;
      }
      failed = route;
    }
    function unavailable(response) {
      return [502, 503, 504].includes(response.status) ||
        (response.ok && !response.headers.get("content-type")?.includes("application/json") && response.status !== 204);
    }
    return async function authFetch(input, init) {
      const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
      const url = new URL(rawUrl);
      if (url.origin !== direct.origin || !url.pathname.startsWith(direct.pathname)) return fetchImpl(input, init);
      const path = url.pathname.slice(direct.pathname.length);
      const signal = originalSignal(input, init);
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const method = String(init?.method || (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")).toUpperCase();
      const safe = method === "GET" || method === "HEAD";
      const route = eligible && proxyPaths.has(path) ? await choose() : direct;
      const send = async destination => {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const target = new URL(destination.href);
        target.pathname += path;
        target.search = url.search;
        const rewritten = typeof Request !== "undefined" && input instanceof Request
          ? new Request(target, input) : target.href;
        return boundedFetch(rewritten, init);
      };
      let response;
      try { response = await send(route); }
      catch (error) {
        if (signal?.aborted) throw error;
        invalidate(route);
        // Never replay a mutation after an uncertain result, even if the
        // alternative route is healthy. Only reads may switch automatically.
        if (!safe || !eligible || !proxyPaths.has(path)) throw error;
        const alternate = route === direct ? proxy : direct;
        if (!await probe(alternate)) throw error;
        selected = alternate; expires = Date.now() + routeTtlMs; failed = null;
        return send(alternate);
      }
      if (!unavailable(response)) return response;
      invalidate(route);
      if (!safe || !eligible || !proxyPaths.has(path)) return response;
      const alternate = route === direct ? proxy : direct;
      if (!await probe(alternate)) return response;
      selected = alternate; expires = Date.now() + routeTtlMs; failed = null;
      return send(alternate);
    };
  }
  function authErrorMessage(error, isSignup) {
    const message = String(error?.message || "");
    if (error?.name === "AbortError" || error?.name === "AuthRetryableFetchError" ||
        error instanceof TypeError || Number(error?.status) >= 500 ||
        /failed to fetch|network|load failed|fetch failed|timeout/i.test(message)) {
      return isSignup
        ? "Не удалось получить ответ от сервера. Регистрация могла завершиться. Проверьте почту и попробуйте войти, прежде чем создавать аккаунт снова."
        : "Нет ответа от сервера. Проверьте интернет и попробуйте войти позже.";
    }
    const messages = {
      invalid_credentials: "Неверная почта или пароль.",
      email_not_confirmed: "Подтвердите почту по ссылке из письма.",
      user_already_exists: "Аккаунт с этой почтой уже существует. Попробуйте войти.",
      email_exists: "Аккаунт с этой почтой уже существует. Попробуйте войти.",
      weak_password: "Используйте более надёжный пароль.",
      over_email_send_rate_limit: "Слишком много писем. Подождите и попробуйте позже.",
      over_request_rate_limit: "Слишком много попыток. Подождите и попробуйте позже.",
      signup_disabled: "Регистрация временно недоступна. Обратитесь к администратору."
    };
    return messages[error?.code] || "Не удалось выполнить действие. Проверьте введённые данные или обратитесь к администратору.";
  }
  const api = { createAuthTransport, authErrorMessage };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FamAuthNetwork = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
