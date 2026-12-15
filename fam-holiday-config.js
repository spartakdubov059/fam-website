/* The production winter season starts in the fairy-tale theme; all preview hosts remain sandboxed. */
(function () {
  var host = window.location.hostname;
  var isDeployPreview = /^deploy-preview-\d+--famru\.netlify\.app$/i.test(host);
  var isSitesPreview = /\.chatgpt\.site$/i.test(host);
  var isLocalSandbox = window.location.search.indexOf("fam-preview=sandbox") !== -1;
  var sandbox = isDeployPreview || isSitesPreview || isLocalSandbox;
  var explicitDemoMatch = /(?:[?&])fam-demo=([^&]*)/.exec(window.location.search);
  var explicitDemo = explicitDemoMatch ? explicitDemoMatch[1] : null;
  // Hosted private previews use synthetic read-only content by default so the
  // shared link looks like a real populated board. Local unit/browser tests keep
  // their empty guest baseline unless fam-demo=1 is explicitly requested.
  var demoMode = sandbox && (explicitDemo === "1" || (explicitDemo !== "0" && !isLocalSandbox));

  window.FAMPreviewSandbox = sandbox;
  /* preview-fixtures:start */
  if (demoMode) {
    var demoUserId = "10000000-0000-4000-8000-000000000001";
    var demoOtherId = "10000000-0000-4000-8000-000000000002";
    var now = Date.now();
    var minutesAgo = function (minutes) { return new Date(now - minutes * 60 * 1000).toISOString(); };
    window.FAMPreviewDemoData = Object.freeze({
      user: Object.freeze({ id: demoUserId, email: "viewer@example.test", aud: "authenticated", role: "authenticated" }),
      profile: Object.freeze({ id: demoUserId, first_name: "Саша", last_name: "Морозов", class_name: "9Б", person_type: "student", role: "student", school_id: "10000000-0000-4000-8000-000000000090", avatar_url: null, created_at: minutesAgo(6000), staff_verification_status: null }),
      listings: Object.freeze([
        { id: "20000000-0000-4000-8000-000000000001", user_id: demoOtherId, status: "active", category: "Вещи", title: "Акварельный набор, почти новый", description: "Набор на 24 цвета и плотный скетчбук. Всё чистое, несколько листов уже использованы для проб. Отдам тому, кому пригодится для ИЗО.", price_text: "450 ₽", photo_status: "approved", _listingImageSignedUrl: "./assets/fam-preview-items/watercolor-set.webp", created_at: minutesAgo(24), is_event: false },
        { id: "20000000-0000-4000-8000-000000000002", user_id: demoOtherId, status: "active", category: "Вещи", title: "Шарф и варежки ручной вязки", description: "Мягкая шерстяная пара в хорошем состоянии. Подойдут на прохладную прогулку после уроков.", price_text: "700 ₽", photo_status: "approved", _listingImageSignedUrl: "./assets/fam-preview-items/winter-scarf.webp", created_at: minutesAgo(72), is_event: false },
        { id: "20000000-0000-4000-8000-000000000003", user_id: demoOtherId, status: "active", category: "Учёба", title: "Помогу разобрать сложные темы по алгебре", description: "Спокойно разберём задачи и подготовимся к самостоятельной. Встречаемся в библиотеке после занятий, 8–9 классы.", price_text: "Бесплатно", photo_status: "approved", _listingImageSignedUrl: "./assets/fam-preview-items/algebra-workbook.webp", created_at: minutesAgo(130), is_event: false },
        { id: "20000000-0000-4000-8000-000000000004", user_id: demoOtherId, status: "active", category: "Творчество", title: "Мастерская бумажных снежинок", description: "Сделаем несколько узоров для школьного холла. Бумагу и безопасные ножницы подготовим на месте.", price_text: "Без оплаты", photo_status: "approved", _listingImageSignedUrl: "./assets/fam-preview-items/paper-ornament.webp", created_at: minutesAgo(210), is_event: false },
        { id: "20000000-0000-4000-8000-000000000005", user_id: demoOtherId, status: "active", category: "Мероприятия", title: "Вечер зимних историй", description: "Читаем короткие рассказы, пьём чай и собираем небольшую выставку открыток в библиотеке.", price_text: "Бесплатно", photo_status: "approved", _listingImageSignedUrl: "./assets/fam-preview-items/paper-ornament.webp", created_at: minutesAgo(36), is_event: true, event_date: new Date(now + 2 * 86400000).toISOString().slice(0, 10), event_time: "17:30", max_seats: 24, event_type: "limited" }
      ]),
      occupancy: Object.freeze([{ event_id: "20000000-0000-4000-8000-000000000005", taken: 8 }]),
      registrations: Object.freeze([]),
      ideas: Object.freeze([]),
      favorites: Object.freeze([]),
      messages: Object.freeze([{ id:"30000000-0000-4000-8000-000000000001", sender_id:demoOtherId, receiver_id:demoUserId, listing_id:"20000000-0000-4000-8000-000000000001", body:"Привет! Набор ещё свободен?", created_at:minutesAgo(12), is_read:true }]),
      notifications: Object.freeze([{ id:"40000000-0000-4000-8000-000000000001", kind:"listing", title:"На доске появилось новое объявление", body:"Посмотри зимние вещи и школьные находки.", created_at:minutesAgo(8), is_read:false }])
    });
  }
  /* preview-fixtures:end */
  window.FAMHolidayConfig = window.FAMHolidayConfig || Object.freeze({
    enabled: true,
    defaultConcept: "fairytale",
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
    "close-auth-modal", "close-description-helper", "close-listing-details", "close-listing-modal", "open-dialog",
    "close-notif", "go-board", "go-profile", "open-auth", "open-description-helper",
    "open-listing-details", "open-listing", "reset-search", "scroll-to-slide", "select-hint-category"
  ]);
  function blockAction(event) {
    if (demoMode && event.type === "submit" && event.target instanceof HTMLFormElement) {
      event.preventDefault(); event.stopImmediatePropagation();
      var notice = document.createElement("div"); notice.className = "fam-preview-readonly-note";
      notice.textContent = "В этом предпросмотре данные синтетические, отправка отключена.";
      notice.setAttribute("role", "status"); document.body.appendChild(notice);
      window.setTimeout(function () { notice.remove(); }, 2800);
      return;
    }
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
