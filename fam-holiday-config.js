/* Seasonal preview defaults to off. Hosted and local previews use synthetic data only. */
(function () {
  var host = window.location.hostname;
  var isDeployPreview = /^deploy-preview-\d+--famru\.netlify\.app$/i.test(host);
  var isSitesPreview = /\.chatgpt\.site$/i.test(host);
  var isLocalSandbox = window.location.search.indexOf("fam-preview=sandbox") !== -1;
  var sandbox = isDeployPreview || isSitesPreview || isLocalSandbox;

  window.FAMPreviewSandbox = sandbox;
  window.FAMHolidayConfig = window.FAMHolidayConfig || Object.freeze({
    enabled: false,
    defaultConcept: null,
    emergencyOff: false
  });

  if (!sandbox) return;

  /* Defense in depth: no off-origin fetch, XHR, EventSource, or WebSocket from demos. */
  var networkPolicy = document.createElement("meta");
  networkPolicy.httpEquiv = "Content-Security-Policy";
  networkPolicy.content = "connect-src 'self'";
  document.head.appendChild(networkPolicy);

  /* The isolated preview must never contact the live Supabase project. */
  var liveOrigin = "https://tfacqpljrvfpcrhdovbu.supabase.co";
  var originalFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var rawUrl = typeof input === "string" ? input : (input instanceof URL ? input.href : input && input.url);
    try {
      var url = new URL(rawUrl, window.location.href);
      if (url.origin === liveOrigin) {
        url = new URL("/__fam-synthetic" + url.pathname + url.search, window.location.origin);
        if (typeof input !== "string" && typeof Request !== "undefined" && input instanceof Request) {
          input = new Request(url.href, input);
        } else {
          input = url.href;
        }
      }
    } catch (_) {
      return Promise.reject(new TypeError("Blocked invalid request in isolated preview"));
    }
    return originalFetch(input, init);
  };

  var safePreviewActions = new Set([
    "close-auth-modal", "close-description-helper", "close-listing-details", "close-listing-modal",
    "close-notif", "go-board", "go-profile", "open-auth", "open-description-helper",
    "open-listing-details", "open-listing", "reset-search", "scroll-to-slide", "select-hint-category"
  ]);
  function blockAction(event) {
    var target = event.target && event.target.closest && event.target.closest("[data-action]");
    if (target && !safePreviewActions.has(target.dataset.action || "")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (event.type === "submit" && event.target && event.target.closest("form")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  document.addEventListener("click", blockAction, true);
  document.addEventListener("submit", blockAction, true);

})();
