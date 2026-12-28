// Send only fixed error codes to the isolated Russian backend; never send error text.
const FAM_RU_DIAGNOSTIC_CODES = new Set([
  "js_runtime", "unhandled_rejection",
  "listings_load_failed", "notifications_load_failed",
  "database_request_failed", "auth_backend_failed"
]);
const FAM_RU_DIAGNOSTIC_AREAS = new Set(["auth", "listings", "notifications", "database", "other"]);
function reportFamSiteError(eventCode, pageArea) {
  if (!FAM_RU_DIAGNOSTIC_CODES.has(eventCode) || !FAM_RU_DIAGNOSTIC_AREAS.has(pageArea)) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  fetch("/api/v1/site-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_code: eventCode, page_area: pageArea }),
    keepalive: true
  }).catch(() => {});
}

window.onerror = function() {
  console.error("Ошибка JavaScript FAM RU");
  reportFamSiteError("js_runtime", "other");
  return false;
};
window.onunhandledrejection = function() {
  console.error("Необработанный промис FAM RU");
  reportFamSiteError("unhandled_rejection", "other");
};

(function(){
    document.body.innerHTML = `
      <div class="bg-decor" aria-hidden="true"><span class="ring2"></span><span class="slash"></span></div>
      <header class="header"><div class="header-inner">
        <a href="#board" class="logo" data-ru-view="board" aria-label="Волна — на доску"><span class="logo-mark" aria-hidden="true"><span class="volna-symbol"></span></span><span class="logo-text"><span class="logo-title">Волна</span><span class="logo-slogan">Свои рядом</span></span></a>
        <div class="header-actions">
          <button id="ruOpenNotifications" class="icon-round" type="button" aria-label="Уведомления" aria-expanded="false" aria-controls="ruNotifications"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><span id="ruNotificationBadge" class="mini-badge" hidden></span></button>
          <a class="button button-primary button-small ru-auth-link" href="/auth/yandex/start" aria-label="Войти через Яндекс ID">Войти</a>
          <button id="ruOpenMessages" class="icon-round" type="button" hidden aria-label="Мои сообщения" aria-expanded="false" aria-controls="ruMessages">💬</button>
          <button id="ruLogout" class="button button-secondary button-small" type="button" hidden>Выйти</button>
        </div>
      </div></header>
      <section id="ruNotifications" class="notif-panel" hidden aria-label="Уведомления">
        <div class="notif-head"><b>Уведомления</b><div><button id="ruNotificationRefresh" class="button button-secondary button-small" type="button">Обновить</button><button id="ruNotificationMarkAll" class="button button-secondary button-small" type="button">Отметить всё прочитанным</button><button id="ruNotificationClear" class="button button-secondary button-small" type="button">Убрать все</button></div></div>
        <p id="ruNotificationStatus" class="ru-note" role="status" aria-live="polite"></p>
        <div id="ruNotificationList" class="ru-message-list" aria-live="polite"></div>
      </section>
      <main id="mainContent">
        <p id="ruAuthStatus" class="ru-note" role="status" aria-live="polite"></p>
        <div id="ruProfileOnboarding" hidden></div>
        <section id="ruInstallSettings" class="ru-account-workflow"><button id="ruHeroRotation" class="button button-secondary button-small" type="button" aria-label="Остановить автопрокрутку" aria-pressed="true">Пауза</button> <button id="ruInstallProfile" type="button" class="volna-install" hidden aria-haspopup="dialog" aria-controls="volnaInstall">Установить Волну</button></section>
        <section id="ruAccountWorkflow" class="ru-account-workflow" hidden aria-label="Управление аккаунтом"></section>
        <section id="ruAvatarWorkflow" class="ru-avatar-workflow" hidden aria-label="Фото профиля"></section>
        <section id="ruIdeaHistory" class="ru-idea-history" hidden aria-label="Мои идеи"></section>
        <section id="ruOwnListings" class="ru-account-workflow" hidden aria-label="Мои объявления"></section>
        <dialog id="ruListingDialog" class="ru-listing-dialog" aria-labelledby="ruListingTitle">
        <div class="ru-listing-dialog-content">
        <button id="ruListingClose" type="button" class="ru-listing-close" aria-label="Закрыть">×</button>
        <h2 id="ruListingTitle">Новое объявление</h2>
        <form id="ruListingForm" class="ru-listing-form" hidden>
          <label>Название<input name="title" maxlength="80" required></label>
          <label>Описание<textarea name="description" maxlength="1000" required></textarea></label>
          <button id="ruDescriptionHelperToggle" class="ru-button ru-description-helper-toggle" type="button">✦ Составить описание</button>
          <section id="ruDescriptionHelper" class="ru-description-helper" hidden aria-label="Локальная помощь с описанием">
            <p id="ruDescriptionHelperNote" class="ru-note" role="status" aria-live="polite"></p>
            <label>Черновик<textarea id="ruDescriptionDraft" maxlength="1000" rows="7"></textarea></label>
            <p id="ruDescriptionSuggestions" class="ru-note"></p>
            <div class="ru-description-helper-actions"><button id="ruDescriptionApply" class="ru-button" type="button">Применить текст</button><button id="ruDescriptionClose" class="ru-button ru-button-secondary" type="button">Закрыть</button></div>
          </section>
          <label>Категория<select name="category" required><option value="Вещи">Вещи</option><option value="Услуги">Услуги</option><option value="Творчество">Творчество</option><option value="Учёба">Учёба</option><option value="Мероприятия">Мероприятия</option></select></label>
          <p id="ruCategoryHint" class="ru-category-hint" role="status" aria-live="polite">Начните вводить название и описание — Волна подскажет подходящую категорию.</p>
          <label>Цена в рублях<input name="price_text" maxlength="50" placeholder="Бесплатно"></label>
          <label>Фото (необязательно)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>
          <p class="ru-note">Не загружайте лица, документы, пропуска и контактные данные. Фото останется закрытым до проверки модератором школы.</p>
          <button class="ru-button" type="submit">Отправить на проверку</button>
        </form>
        <p id="ruSubmitStatus" class="ru-note" role="status" aria-live="polite"></p>
        </div>
        </dialog>
        <section id="ruMessages" class="ru-messages" hidden aria-label="Сообщения">
          <div class="ru-messages-heading"><h2>Сообщения</h2><button id="ruMessagesBack" class="ru-button" type="button" hidden>К диалогам</button><button id="ruPendingMessages" class="ru-button" type="button">На проверке</button></div>
          <p id="ruMessagesStatus" class="ru-note" role="status" aria-live="polite"></p>
          <div id="ruMessageList" class="ru-message-list" aria-live="polite"></div>
          <form id="ruMessageForm" class="ru-message-form" hidden>
            <input name="body" maxlength="1000" required aria-label="Текст сообщения" placeholder="Сообщение">
            <button class="ru-message-send" type="submit">Отправить</button>
          </form>
        </section>
        <section id="ruModeration" class="ru-moderation" hidden aria-label="Очередь школьной модерации"><h2>Проверка объявлений и фото</h2><p id="ruModerationStatus" class="ru-note" role="status" aria-live="polite"></p><div id="ruAvatarReviewQueue"></div><div id="ruModerationQueue"></div>
          <section id="ruDeletionRequestSubmit" hidden aria-label="Обращение об удалении аккаунта">
            <h3>Обращение по аккаунту школы</h3>
            <p class="ru-note">Обращение увидит только администратор вашей школы. Оно не удаляет аккаунт автоматически; указывайте факты без контактов и личных сведений.</p>
            <form id="ruDeletionRequestForm">
              <label>Аккаунт<select id="ruDeletionTarget" required></select></label>
              <label>Причина<select id="ruDeletionReasonCode" required><option value="rules_violation">Нарушение правил</option><option value="harassment">Травля или преследование</option><option value="fake_account">Поддельный аккаунт</option><option value="spam">Спам</option><option value="other">Другая причина</option></select></label>
              <label>Что произошло? (15–500 символов)<textarea id="ruDeletionReason" required minlength="15" maxlength="500"></textarea></label>
              <button class="ru-button" type="submit">Отправить администратору</button>
            </form>
            <p id="ruDeletionRequestStatus" class="ru-note" role="status" aria-live="polite"></p>
            <h3>Мои обращения</h3><div id="ruDeletionOwnRequests"></div>
          </section>
          <section id="ruDeletionRequestReview" hidden aria-label="Обращения школы об удалении аккаунта">
            <h3>Обращения по аккаунтам</h3>
            <p class="ru-note">Администратор этой школы может отклонить обращение или одобрить окончательное удаление аккаунта и связанных данных. Для удаления нужны явное подтверждение через Яндекс ID и точная фраза подтверждения.</p>
            <p id="ruDeletionReviewStatus" class="ru-note" role="status" aria-live="polite"></p>
            <div id="ruDeletionReviewQueue"></div>
          </section>
        </section>
        <section id="boardSection" class="hero-wrap ru-hero" role="region" aria-roledescription="карусель" aria-label="Баннеры Волны">
          <div id="bannerCarousel" class="hero" role="group" aria-roledescription="слайды" tabindex="0">
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-01.jpg" width="1200" height="675" alt="Зимний знак сообщества рядом с лицеем. Волна — свои рядом." fetchpriority="high"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-02.jpg" width="1200" height="675" alt="Радиостудия лицея: микрофоны и пульт. Голос Лицея." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-03.jpg" width="1200" height="675" alt="Маршрут прогулки по Сочи и природе вокруг лицея." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-04.jpg" width="1200" height="675" alt="Ученический совет: идеи учеников становятся общими решениями." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-05.jpg" width="1200" height="675" alt="КиноДумка: смотрим фильмы и обсуждаем их вместе." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-06.jpg" width="1200" height="675" alt="Лицейский формат: сцена для встреч и школьных событий." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-07.jpg" width="1200" height="675" alt="Тихая встреча школьного сообщества после уроков." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-08.jpg" width="1200" height="675" alt="Лига внешкольных достижений." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-10.jpg" width="1200" height="675" alt="Открывай новое: призма света на фоне школьного двора." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-11.jpg" width="1200" height="675" alt="Лицей в объективе: кадры школьных историй." loading="lazy"></div>
            <div class="hero-slide hero-img"><img data-base-src="/assets/volna-banner-12.jpg" width="1200" height="675" alt="Волонтёрский отряд Агрегатор счастья." loading="lazy"></div>
            <div class="hero-slide hero-brand"><span class="hero-crown">👑</span><h1 class="hero-script">Найди <span>своих.</span></h1><p class="hero-sub">Объявления, идеи и помощь рядом</p><button id="ruHeroCta" class="hero-cta" type="button">Начать →</button><span class="hero-spark">✦</span><span class="hero-graffiti">Волна.</span><span class="ai-live"><i></i>Проверка перед публикацией</span></div>
            <div class="hero-slide ru-promo ru-promo-create"><span class="db-emoji">🎁</span><div class="db-title">Размести объявление</div><div class="db-sub">бесплатно!</div><button id="ruPromoCreate" class="hero-cta" type="button">Создать →</button></div>
            <div class="hero-slide ru-promo ru-promo-things"><span class="db-emoji">🛍️</span><div class="db-title">Вещи и услуги</div><div class="db-sub">всё рядом</div><button class="hero-cta" type="button" data-ru-promo-category="Вещи">Показать →</button></div>
            <div class="hero-slide ru-promo ru-promo-safety"><span class="db-emoji">🤖</span><div class="db-title">Проверка публикаций</div><div class="db-sub">Автофильтр спама и личных данных</div></div>
            <div class="hero-slide ru-promo ru-promo-study"><span class="db-emoji">🎓</span><div class="db-title">Учёба</div><div class="db-sub">помощь и подготовка</div><button class="hero-cta" type="button" data-ru-promo-category="Учёба">Показать →</button></div>
          </div>
          <div id="ruHeroDots" class="hero-dots" aria-label="Выбор баннера"></div>
          <div class="hero-carousel-controls">
            <button id="ruHeroPrevious" type="button" aria-label="Предыдущий баннер">‹</button>
            <button id="ruHeroNext" type="button" aria-label="Следующий баннер">›</button>
          </div>
        </section>
        <button type="button" class="volna-install" hidden aria-haspopup="dialog" aria-controls="volnaInstall">Установить Волну</button>
        <section class="ru-discovery" aria-label="Поиск объявлений">
          <label class="search-pill"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg><input id="ruSearchInput" type="search" maxlength="120" placeholder="Поиск по названию или описанию…" aria-label="Поиск по объявлениям"></label>
          <div class="cat-tiles">
            <button class="cat-tile t-things" type="button" data-ru-category="Вещи"><span class="tile-emoji">🛍️</span>Вещи</button>
            <button class="cat-tile t-services" type="button" data-ru-category="Услуги"><span class="tile-emoji">⚡</span>Услуги</button>
            <button class="cat-tile t-study" type="button" data-ru-category="Учёба"><span class="tile-emoji">🎓</span>Учёба</button>
            <button class="cat-tile t-events" type="button" data-ru-category="Мероприятия"><span class="tile-emoji">🎭</span>Афиша</button>
          </div>
          <div class="foryou-row"><h2>Для тебя <span class="spark">✨</span></h2><button class="pill-all" id="ruShowAllListings" type="button">Все объявления →</button></div>
        </section>
        <section id="ruAfishaFeed" class="ru-afisha-feed" aria-label="Афиша и школьная лента">
          <section id="ruPulse" class="ru-pulse" aria-label="Афиша: новости, опросы и мероприятия"></section>
          <section id="publicListings" class="ru-listings" aria-live="polite" aria-label="Опубликованные объявления"></section>
        </section>
        <nav id="ruTabbar" class="tabbar" aria-label="Основная навигация">
          <span class="tabbar-indicator" id="ruTabIndicator"></span>
          <button class="tab-btn active" type="button" data-ru-view="board" aria-pressed="true"><span class="tab-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="1.5"/><path d="M6 8h8M6 11h12M4 20h16"/></svg></span><span class="tab-label">Доска</span></button>
          <button class="tab-btn" type="button" data-ru-view="messages" aria-pressed="false"><span class="tab-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z"/></svg><span class="tabbar-badge" id="ruChatBadge" hidden></span></span><span class="tab-label">Чат</span></button>
          <button class="tab-btn" type="button" data-ru-view="favorites" aria-pressed="false"><span class="tab-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z"/></svg></span><span class="tab-label">Избранное</span></button>
          <button class="tab-btn" type="button" data-ru-view="profile" aria-pressed="false"><span class="tab-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg><span class="tabbar-badge safety-badge" id="ruSafetyBadge" hidden></span></span><span class="tab-label">Профиль</span></button>
          <button class="tab-plus" id="ruCreateListing" type="button" aria-label="Создать объявление"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M12 5v14M5 12h14"/></svg></button>
        </nav>
      </main><footer class="footer"><span class="footer-brand">Волна</span></footer>
      <dialog id="volnaInstall" aria-labelledby="volnaInstallTitle">
        <form method="dialog"><button aria-label="Закрыть" type="submit">×</button></form>
        <button type="button" class="vi-back" hidden>‹ Назад к выбору устройства</button>
        <div class="vi-picker">
          <img src="/assets/volna-pwa-192.png" width="52" height="52" alt="">
          <h2 id="volnaInstallTitle">Установи Волну на своё устройство</h2>
          <p>Выбери устройство — мы покажем, как добавить Волну и открывать её как приложение.</p>
          <div class="vi-devices"></div>
        </div>
        <div class="vi-guide" hidden>
          <h2 id="vi-device"></h2>
          <div class="vi-art" aria-hidden="true"><span class="vi-action"></span><span>→</span>
            <span class="vi-screen"><img src="/assets/volna-pwa-192.png" width="36" height="36" alt="">Волна</span></div>
          <button type="button" class="button button-primary vi-native" hidden>Установить Волну</button>
          <ol></ol><p>На устройстве появится иконка Волны. Нажимай на неё, чтобы открывать Волну как приложение.</p>
          <button type="button" class="vi-done">Готово</button>
        </div>
      </dialog>`;

    const scrollToBoard = (target = document.getElementById('publicListings'), block = 'start') => {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      target?.scrollIntoView?.({ behavior: reduced ? 'instant' : 'smooth', block });
    };
    const search = document.getElementById('ruSearchInput');
    let searchTimer;
    const searchBoard = () => {
      clearTimeout(searchTimer);
      const selected = document.querySelector('.cat-tile.active')?.dataset.ruCategory;
      document.dispatchEvent(new CustomEvent('famru:board-query', { detail: {
        search: search.value.trim(), category: selected === 'Мероприятия' ? 'Афиша' : selected || 'Все',
      } }));
    };
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(searchBoard, 250);
    });
    search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); searchBoard(); scrollToBoard(); } });
    document.addEventListener('famru:board-state', event => {
      clearTimeout(searchTimer);
      search.value = event.detail.search;
      const selected = event.detail.category === 'Афиша' ? 'Мероприятия' : event.detail.category;
      document.querySelectorAll('.cat-tile[data-ru-category]').forEach(tile => {
        tile.classList.toggle('active', tile.dataset.ruCategory === selected);
      });
    });
    document.querySelectorAll('.cat-tile[data-ru-category]').forEach(tile => tile.addEventListener('click', () => {
      const wasActive = tile.classList.contains('active');
      document.querySelectorAll('.cat-tile').forEach(item => item.classList.remove('active'));
      if (!wasActive) tile.classList.add('active');
      searchBoard();
      scrollToBoard(tile.dataset.ruCategory === 'Мероприятия' && !wasActive
        ? document.getElementById('ruAfishaFeed') : document.getElementById('publicListings'));
    }));
    document.getElementById('ruShowAllListings').addEventListener('click', () => {
      search.value = '';
      document.querySelectorAll('.cat-tile').forEach(item => item.classList.remove('active'));
      searchBoard();
      scrollToBoard();
    });
    document.getElementById('ruCreateListing').addEventListener('click', () => {
      const form = document.getElementById('ruListingForm');
      if (form.getAttribute('data-ru-listing-ready') !== 'true') {
        document.querySelector('.ru-auth-link')?.scrollIntoView({ block: 'center' });
        return;
      }
      const dialog = document.getElementById('ruListingDialog');
      if (!dialog || dialog.open) return;
      form.hidden = false;
      dialog.showModal();
    });
    const listingDialog = document.getElementById('ruListingDialog');
    document.getElementById('ruListingClose').addEventListener('click', () => listingDialog.close());
    listingDialog.addEventListener('click', event => { if (event.target === listingDialog) listingDialog.close(); });
    listingDialog.addEventListener('close', () => {
      document.getElementById('ruListingForm').hidden = true;
      if (window.location.hash === '#create-listing') window.history.replaceState(null, '', '#board');
      document.getElementById('ruCreateListing')?.focus();
    });
    document.getElementById('ruPromoCreate').addEventListener('click', () => document.getElementById('ruCreateListing').click());
    document.querySelectorAll('[data-ru-promo-category]').forEach(button => button.addEventListener('click', () => {
      const tile = [...document.querySelectorAll('.cat-tile[data-ru-category]')].find(item => item.dataset.ruCategory === button.dataset.ruPromoCategory);
      tile?.click();
    }));
    document.getElementById('ruHeroCta').addEventListener('click', () => scrollToBoard(document.querySelector('.ru-discovery')));
    return;
})();

// The role selector exists only on the loopback synthetic staging server.
// Never expose test controls on a deployed site.
if (['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) {
  fetch('/local-tools', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
    .then(async response => {
      if (!response.ok || !(await response.text()).includes('Волна RU — локальные сценарии')) return;
      const header = document.querySelector('.header');
      if (!header || document.getElementById('ruLocalPreviewLink')) return;
      const link = document.createElement('a');
      link.id = 'ruLocalPreviewLink';
      link.className = 'button button-secondary button-small';
      link.href = '/local-tools';
      link.textContent = 'Локальный стенд · Тестовые роли';
      link.setAttribute('aria-label', 'Локальный предпросмотр — выбрать тестовую роль');
      header.after(link);
    }).catch(() => {});
}
