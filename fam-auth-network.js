/* Authentication transport for the static Волна application. */
(function (root) {
  "use strict";
  function createAuthTransport({ fetchImpl, pageOrigin, supabaseUrl, publishableKey,
    proxyOrigin = "https://famru.netlify.app", probeTimeoutMs = 4000, timeoutMs = 25000 }) {
    const direct = new URL("/auth/v1/", supabaseUrl);
    const proxy = new URL("/wave-auth/", proxyOrigin);
    let routePromise;
    async function boundedFetch(input, init = {}, limit = timeoutMs) {
      const controller = new AbortController();
      const signal = init.signal || (typeof Request !== "undefined" && input instanceof Request ? input.signal : null);
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, limit);
      try { return await fetchImpl(input, { ...init, signal: controller.signal }); }
      finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    async function selectRoute() {
      if (pageOrigin !== "https://spartakdubov059.github.io" && pageOrigin !== proxy.origin) return direct;
      try {
        const response = await boundedFetch(new URL("settings", proxy).href, {
          method: "GET", headers: { apikey: publishableKey }, cache: "no-store",
          credentials: "omit", redirect: "error"
        }, probeTimeoutMs);
        if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return direct;
        const settings = await response.json();
        if (settings && typeof settings.external === "object" && settings.external !== null &&
            typeof settings.disable_signup === "boolean") return proxy;
      } catch (_) {}
      return direct;
    }
    return async function authFetch(input, init) {
      const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
      const url = new URL(rawUrl);
      if (url.origin !== direct.origin || !url.pathname.startsWith(direct.pathname)) return fetchImpl(input, init);
      routePromise ||= selectRoute();
      const route = await routePromise;
      const target = new URL(route.href);
      target.pathname += url.pathname.slice(direct.pathname.length);
      target.search = url.search;
      const rewritten = typeof Request !== "undefined" && input instanceof Request
        ? new Request(target, input) : target.href;
      // Never replay a mutation on another route after an uncertain result.
      return boundedFetch(rewritten, init);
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
