import { openNotifiedListing } from './public-board.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELEASES = Object.freeze([
  { id: 'release:fam-ru-copy-2026-11', title: 'Волна', text: 'Основные школьные сценарии перенесены в отдельную российскую копию.', time: Date.parse('2026-11-17T00:00:00Z') },
  { id: 'release:fam-ru-private-media-2026-11', title: 'Волна', text: 'Фото школьных идей, объявлений и профилей проходят ручную проверку сотрудниками своей школы.', time: Date.parse('2026-11-17T00:00:00Z') },
]);

function node(document, tag, className, text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

export async function initializeNotifications({ document = globalThis.document, fetchImpl = globalThis.fetch, now = Date.now, timers = globalThis, readTimeoutMs = 8000 } = {}) {
  let open = document?.getElementById('ruOpenNotifications');
  let panel = document?.getElementById('ruNotifications');
  let status = document?.getElementById('ruNotificationStatus');
  let list = document?.getElementById('ruNotificationList');
  let badge = document?.getElementById('ruNotificationBadge');
  const chatBadge = document?.getElementById('ruChatBadge');
  function setChatBadge(count) {
    if (!chatBadge) return;
    const known = Number.isInteger(count) && count >= 0 && count <= 10;
    chatBadge.hidden = known && count === 0;
    chatBadge.textContent = known ? (count >= 10 ? '9+' : String(count)) : '?';
    chatBadge.title = known ? (count ? 'Непрочитанные сообщения' : '') : 'Не удалось проверить непрочитанные сообщения';
  }
  let refreshButton = document?.getElementById('ruNotificationRefresh');
  let clearButton = document?.getElementById('ruNotificationClear');
  let markAllButton = document?.getElementById('ruNotificationMarkAll');
  if (!open || !panel || !status || !list || !badge || !refreshButton) {
    const messagesButton = document?.getElementById('ruOpenMessages');
    const shell = messagesButton?.parentElement;
    if (!shell) return;
    open = node(document, 'button', 'ru-button', 'Уведомления');
    open.id = 'ruOpenNotifications'; open.type = 'button'; open.setAttribute('aria-expanded', 'false');
    panel = node(document, 'section', 'ru-messages'); panel.id = 'ruNotifications'; panel.hidden = true;
    panel.setAttribute('aria-label', 'Уведомления');
    badge = node(document, 'span', '', ''); badge.id = 'ruNotificationBadge'; badge.hidden = true; open.append(badge);
    const heading = node(document, 'div', 'ru-messages-heading'); heading.append(node(document, 'h2', '', 'Уведомления'));
    refreshButton = node(document, 'button', 'ru-button', 'Обновить'); refreshButton.id = 'ruNotificationRefresh'; refreshButton.type = 'button';
    clearButton = node(document, 'button', 'ru-button', 'Убрать все'); clearButton.id = 'ruNotificationClear'; clearButton.type = 'button';
    markAllButton = node(document, 'button', 'ru-button', 'Отметить всё прочитанным'); markAllButton.id = 'ruNotificationMarkAll'; markAllButton.type = 'button';
    heading.append(refreshButton, markAllButton, clearButton);
    status = node(document, 'p', 'ru-note', ''); status.id = 'ruNotificationStatus'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    list = node(document, 'div', 'ru-message-list'); list.id = 'ruNotificationList'; list.setAttribute('aria-live', 'polite');
    panel.append(heading, status, list);
    if (typeof messagesButton.before === 'function') messagesButton.before(open, panel); else shell.append(open, panel);
  }
  if (!open || !panel || !status || !list || !badge || !refreshButton || typeof fetchImpl !== 'function') return;

  const request = async (url, init = {}) => {
    const readOnly = !init.method || init.method === 'GET'
      || (url === '/api/v1/notification-reads' && init.method === 'POST'
        && typeof init.body === 'string' && Array.isArray(JSON.parse(init.body).lookup_keys));
    const controller = readOnly ? new AbortController() : null;
    let timeout;
    const operation = async () => {
      const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json' }, ...init, ...(controller ? { signal: controller.signal } : {}) });
      return { response, result: await response.json().catch(() => null) };
    };
    if (!controller) return operation();
    try {
      return await Promise.race([operation(), new Promise((_, reject) => {
        timeout = setTimeout(() => { controller.abort(); reject(Error('notification_read_timeout')); }, readTimeoutMs);
      })]);
    } finally { clearTimeout(timeout); }
  };
  let feed = [];
  let olderMessages = [], latestMessages = [], messageCursor = null, olderLoaded = false, loadingOlder = false;
  const olderButton = node(document, 'button', 'ru-button', 'Старые сообщения');
  olderButton.type = 'button'; olderButton.hidden = true;
  let olderListings = [], latestListings = [], listingCursor = null, listingsExpanded = false, loadingListings = false;
  const olderListingsButton = node(document, 'button', 'ru-button', 'Старые объявления');
  olderListingsButton.type = 'button'; olderListingsButton.hidden = true;
  panel.append(olderListingsButton, olderButton);
  let sequence = 0;
  let bulkBusy = false;
  let profileId = null, timer = null, failures = 0, mutations = 0, suspended = false, partial = false, restorePanel = false;
  function cancelRefresh() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }
  function scheduleRefresh(soon = false) {
    cancelRefresh();
    if (!profileId || document.hidden || suspended || mutations || typeof document.addEventListener !== 'function') return;
    timer = timers.setTimeout(() => { timer = null; void refresh(true); }, soon ? 750 : Math.min(900000, 120000 * 2 ** failures));
  }
  async function mutate(action) {
    mutations++; ++sequence; cancelRefresh();
    try { return await action(); }
    finally { mutations--; scheduleRefresh(true); }
  }
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) cancelRefresh(); else scheduleRefresh(); });
  document.defaultView?.addEventListener?.('pagehide', () => {
    suspended = true; ++sequence; cancelRefresh();
    restorePanel = !panel.hidden && !!profileId;
    panel.hidden = true; open.setAttribute('aria-expanded', 'false');
    list.replaceChildren(); badge.hidden = true;
    if (chatBadge) chatBadge.hidden = true;
  });
  document.defaultView?.addEventListener?.('pageshow', async () => {
    if (!suspended) return;
    suspended = false;
    if (!profileId) { await refresh(); return; }
    const owner = profileId, generation = ++sequence, reopen = restorePanel;
    restorePanel = false;
    try {
      const me = await request('/api/v1/me');
      if (generation !== sequence || suspended) return;
      if (!me.response.ok || me.result?.profile?.id !== owner) throw Error('session_changed');
      panel.hidden = !reopen; open.setAttribute('aria-expanded', String(reopen));
      await refresh();
    } catch {
      if (generation !== sequence || suspended) return;
      clearFeed(); status.textContent = 'Не удалось подтвердить сеанс. Войдите заново или обновите уведомления.';
    }
  });
  function clearFeed() {
    profileId = null; partial = false; feed = []; olderMessages = []; latestMessages = []; messageCursor = null; olderLoaded = false;
    olderListings = []; latestListings = []; listingCursor = null; listingsExpanded = false;
    olderListingsButton.hidden = true;
    olderButton.hidden = true; badge.hidden = true; badge.textContent = ''; list.replaceChildren(); cancelRefresh();
    if (markAllButton) markAllButton.disabled = true;
    if (clearButton) clearButton.disabled = true;
    if (chatBadge) { chatBadge.hidden = true; chatBadge.textContent = ''; chatBadge.title = ''; }
  }
  document.addEventListener?.('famru:message-read', () => {
    if (!profileId || document.hidden || suspended || mutations) return;
    cancelRefresh();
    timer = timers.setTimeout(() => { timer = null; void refresh(true); }, 750);
  });

  function render() {
    const unread = feed.filter(item => item.isRead !== true).length;
    if (markAllButton) markAllButton.disabled = bulkBusy || unread === 0;
    if (clearButton) clearButton.disabled = bulkBusy || feed.length === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.hidden = unread === 0;
    list.replaceChildren();
    for (const notification of feed) {
      const item = node(document, 'article', `ru-message-dialog${notification.isRead ? ' is-read' : ''}`);
      item.append(node(document, 'strong', '', notification.title));
      item.append(node(document, 'p', 'ru-note', notification.text));
      if (Number.isFinite(notification.time)) item.append(node(document, 'small', 'ru-note', new Date(notification.time).toLocaleString('ru-RU')));
      const actions = node(document, 'div', 'ru-notification-actions');
      if (notification.kind === 'listing' && UUID.test(notification.listingId || '')) {
        const openListing = node(document, 'button', 'ru-button', 'Открыть объявление'); openListing.type = 'button';
        openListing.addEventListener('click', async () => {
          if (openListing.disabled) return;
          openListing.disabled = true;
          try { await openNotifiedListing({ id: notification.listingId, document, fetchImpl, trigger: openListing }); }
          catch { status.textContent = 'Объявление недоступно. Возможно, оно удалено или больше не опубликовано.'; }
          finally { openListing.disabled = false; }
        });
        actions.append(openListing);
      }
      if (notification.kind === 'message' && UUID.test(notification.senderId || '')) {
        const chat = node(document, 'button', 'ru-button', 'Открыть чат'); chat.type = 'button';
        chat.addEventListener('click', () => {
          const EventConstructor = document.defaultView?.CustomEvent || globalThis.CustomEvent;
          if (typeof EventConstructor !== 'function' || typeof document.dispatchEvent !== 'function') return;
          panel.hidden = true; open.setAttribute('aria-expanded', 'false');
          document.dispatchEvent(new EventConstructor('famru:open-message', { detail: { peerId: notification.senderId, listingId: notification.listingId || '' } }));
        });
        actions.append(chat);
      }
      if (!notification.isRead) {
        const mark = node(document, 'button', 'ru-button', 'Отметить прочитанным'); mark.type = 'button';
        mark.addEventListener('click', () => { void mutate(() => markRead([notification])); }); actions.append(mark);
      } else actions.append(node(document, 'span', 'ru-note', '✓ Прочитано'));
      const dismiss = node(document, 'button', 'ru-button', 'Убрать'); dismiss.type = 'button';
      dismiss.addEventListener('click', () => { void mutate(() => dismissNotification(notification)); }); actions.append(dismiss);
      item.append(actions); list.append(item);
    }
    if (!feed.length) status.textContent = 'Уведомлений пока нет. Новые события появятся здесь.';
    else if (unread) status.textContent = `Непрочитанных уведомлений: ${unread}.`;
    else status.textContent = 'Новых уведомлений нет.';
    if (partial) status.textContent += ' Часть уведомлений временно недоступна. Обновите список позже.';
  }

  async function saveKeys(keys, owner) {
    if (!UUID.test(owner || '') || profileId !== owner) throw new Error('account_changed');
    if (!keys.length) return;
    const unique = [...new Set(keys)];
    for (let offset = 0; offset < unique.length; offset += 100) {
    const result = await request('/api/v1/notification-reads', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ expected_account_id: owner, notification_keys: unique.slice(offset, offset + 100) }),
    });
    if (!result.response.ok || result.result?.ok !== true) throw new Error('notification_state_save_failed');
      if (profileId !== owner) throw new Error('account_changed');
    }
  }

  async function markRead(items, owner = profileId) {
    if (!UUID.test(owner || '') || profileId !== owner) return false;
    const selected = items.filter(item => !item.isRead);
    if (!selected.length) return true;
    try {
      const messageIds = [...new Set(selected.filter(item => item.kind === 'message' && item.recordId).map(item => item.recordId))];
      for (let offset = 0; offset < messageIds.length; offset += 100) {
        const read = await request('/api/v1/messages/read', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ expected_account_id: owner, message_ids: messageIds.slice(offset, offset + 100) }) });
        if (!read.response.ok || read.result?.ok !== true) throw new Error('message_read_failed');
      }
      await saveKeys(selected.map(item => item.id), owner);
      selected.forEach(item => { item.isRead = true; });
      render();
      return true;
    } catch {
      status.textContent = 'Не удалось сохранить прочтение. Попробуйте ещё раз.';
      return false;
    }
  }

  async function dismissNotification(notification) {
    const owner = profileId;
    try {
      if (notification.kind === 'message' && notification.recordId && !notification.isRead) {
        const read = await request('/api/v1/messages/read', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expected_account_id: owner, message_ids: [notification.recordId] }) });
        if (!read.response.ok) throw new Error('message_read_failed');
      }
      await saveKeys([`dismissed:${notification.id}`], owner);
      feed = feed.filter(item => item.id !== notification.id);
      render();
    } catch { status.textContent = 'Не удалось убрать уведомление. Попробуйте ещё раз.'; }
  }

  async function refresh(silent = false) {
    if (mutations) return;
    cancelRefresh();
    const refreshId = ++sequence;
    if (!silent) { status.textContent = 'Загружаем уведомления…'; list.replaceChildren(); }
    try {
      const me = await request('/api/v1/me');
      if (refreshId !== sequence) return;
      if (me.response.status === 401 || me.response.status === 403) { clearFeed(); status.textContent = 'Войдите через Яндекс ID, чтобы получать уведомления.'; return; }
      const profile = me.result?.profile;
      if (!me.response.ok || !UUID.test(profile?.id || '')) throw new Error('profile_unavailable');
      if (profileId && profileId !== profile.id) clearFeed();
      profileId = profile.id;
      const daysAgo = now() - 14 * 24 * 60 * 60 * 1000;
      const role = profile.role;
      let incomplete = false;
      const optional = async (url, key) => {
        try {
          const result = await request(url);
          if (!result.response.ok || !result.result || !Object.hasOwn(result.result, key)
              || (key !== 'request' && !Array.isArray(result.result[key]))) {
            incomplete = true;
            return null;
          }
          return result.result[key];
        } catch { incomplete = true; return null; }
      };
      const [inbox, listings, ideas, eventReviews, roleRequests, roleReview, deletionRequests, myDeletionRequests] = await Promise.all([
        request('/api/v1/notifications/messages'),
        request('/api/v1/notifications/listings').catch(() => null),
        ['school_admin', 'council_member'].includes(role) ? optional('/api/v1/school/ideas', 'ideas') : Promise.resolve(null),
        ['school_admin', 'council_member'].includes(role) ? optional('/api/v1/event-registrations/review', 'applications') : Promise.resolve(null),
        role === 'student' ? optional('/api/v1/role-requests', 'request') : Promise.resolve(null),
        role === 'school_admin' ? optional('/api/v1/role-requests/review', 'requests') : Promise.resolve(null),
        role === 'school_admin' ? optional('/api/v1/deletion-requests/review', 'requests') : Promise.resolve(null),
        role === 'council_member' ? optional('/api/v1/deletion-requests', 'requests') : Promise.resolve(null),
      ]);
      if (refreshId !== sequence) return;
      if (!inbox.response.ok || !Array.isArray(inbox.result?.messages)) throw new Error('messages_unavailable');
      if (!listings?.response.ok || !Array.isArray(listings.result?.listings)) {
        incomplete = true;
      } else {
        latestListings = listings.result.listings;
        if (!listingsExpanded) listingCursor = listings.result.has_more === true
          && typeof listings.result.next_cursor === 'string' ? listings.result.next_cursor : null;
      }
      olderListingsButton.hidden = !listingCursor;
      setChatBadge(inbox.result.unread_badge_count);
      latestMessages = inbox.result.messages.slice(0, 50);
      if (!olderLoaded) messageCursor = inbox.result.has_more === true && typeof inbox.result.next_cursor === 'string'
        ? inbox.result.next_cursor : null;
      olderButton.hidden = !messageCursor;
      const items = RELEASES.map(item => ({ ...item, kind: 'release' }));
      const add = item => { if (item && typeof item.id === 'string' && item.id.length <= 210) items.push(item); };
      [...new Map([...olderListings, ...latestListings].map(row => [row?.id, row])).values()]
        .filter(row => row && typeof row.id === 'string'
        && Number.isFinite(Date.parse(row.created_at || '')) && Date.parse(row.created_at) >= daysAgo)
        .forEach(row => add({ id: `school-listing:${row.id}`, kind: 'listing',
          listingId: row.id, title: row.is_event ? 'Новое мероприятие школы' : 'Новое объявление школы',
          text: row.title || 'Опубликован новый материал', time: Date.parse(row.created_at) }));
      if (Array.isArray(ideas)) ideas.filter(row => (row?.ai_status === 'approved'
        || (role === 'school_admin' && row?.ai_status === 'pending'))
        && Number.isFinite(Date.parse(row.created_at || '')) && Date.parse(row.created_at) >= daysAgo)
        .slice(0, 8).forEach(row => add({ id: row.ai_status === 'pending' ? `school-idea-pending:${row.id}` : `school-idea:${row.id}`, kind: 'idea', title: 'Новая идея ученика',
          text: row.ai_status === 'approved' ? String(row.text || 'Предложена новая идея').slice(0, 110)
            : 'Идея ожидает проверки безопасности.', time: Date.parse(row.created_at) }));
      [...new Map([...olderMessages, ...latestMessages].map(row => [row?.id, row])).values()]
        .filter(message => message && UUID.test(message.id || '') && UUID.test(message.sender_id || '')
        && message.receiver_id === profile.id && typeof message.body === 'string')
        .sort((a, b) => Date.parse(b.created_at || '') - Date.parse(a.created_at || ''))
        .forEach(message => add({ id: `message:${message.id}`, recordId: message.id, senderId: message.sender_id, listingId: message.listing_id, kind: 'message', is_read: message.is_read === true,
          title: message.is_read ? 'Сообщение' : 'Новое сообщение', text: message.body.slice(0, 100),
          time: Date.parse(message.created_at || '') }));
      if (Array.isArray(eventReviews)) eventReviews.slice(0, 20).forEach(row => add({
        id: `event-registration:${row.event_id}:${row.user_id}`, kind: 'registration', title: 'Заявка на мероприятие',
        text: row.event_title ? `Новая заявка на «${row.event_title}»` : 'Появилась новая заявка на ваше мероприятие',
        time: Date.parse(row.created_at || '') }));
      if (Array.isArray(roleReview)) roleReview.filter(row => ['pending', 'reviewing'].includes(row.status)).slice(0, 20).forEach(row => add({
        id: `school-access-request:${row.request_id || row.id}`, kind: 'access-request', title: 'Заявка на роль в школе',
        text: 'Новая заявка ожидает решения администратора школы.', time: Date.parse(row.created_at || '') }));
      if (roleRequests && ['approved', 'rejected'].includes(roleRequests.status)
          && Date.parse(roleRequests.reviewed_at || roleRequests.created_at || '') >= daysAgo) add({
        id: `school-access-result:${roleRequests.request_id || roleRequests.id}:${roleRequests.status}`, kind: 'access-result',
        title: roleRequests.status === 'approved' ? 'Заявка одобрена' : 'Заявка рассмотрена',
        text: roleRequests.status === 'approved' ? 'Ваша заявка на роль в школе одобрена.' : 'Ваша заявка рассмотрена.',
        time: Date.parse(roleRequests.reviewed_at || roleRequests.created_at || '') });
      if (Array.isArray(deletionRequests)) deletionRequests.slice(0, 20).forEach(row => add({
        id: `account-deletion-request:${row.request_id || row.id}`, kind: 'deletion-request', title: 'Запрос на проверку аккаунта',
        text: `Запрос ожидает решения · ${String(row.reason_code || 'прочая причина').slice(0, 80)}`,
        time: Date.parse(row.created_at || '') }));
      if (Array.isArray(myDeletionRequests)) myDeletionRequests
        .filter(row => row && typeof row.request_id === 'string' && UUID.test(row.request_id)
          && ['approved', 'rejected'].includes(row.status)
          && Number.isFinite(Date.parse(row.reviewed_at || row.created_at || ''))
          && Date.parse(row.reviewed_at || row.created_at || '') >= daysAgo)
        .slice(0, 10).forEach(row => {
          const approved = row.status === 'approved';
          add({ id: `account-deletion-result:${row.request_id}:${row.status}`, kind: 'deletion-result',
            title: approved ? 'Запрос Совета одобрен' : 'Запрос Совета отклонён',
            text: approved ? 'Администратор школы одобрил запрос на удаление аккаунта.'
              : typeof row.review_note === 'string' && row.review_note.trim()
                ? `Администратор отклонил запрос: ${row.review_note.trim().slice(0, 180)}`
                : 'Администратор школы отклонил запрос на удаление аккаунта.',
            time: Date.parse(row.reviewed_at || row.created_at || '') });
        });

      const ordered = items.sort((a, b) => (Number.isFinite(b.time) ? b.time : 0) - (Number.isFinite(a.time) ? a.time : 0)).slice(0, 60 + olderMessages.length + olderListings.length);
      // Look up only the visible entries and their dismissal markers. The
      // account's full history may exceed the legacy list endpoint limit.
      const keys = [...new Set(ordered.flatMap(item => [item.id, `dismissed:${item.id}`]))];
      const readKeys = new Set();
      for (let offset = 0; offset < keys.length; offset += 100) {
        const batch = keys.slice(offset, offset + 100);
        const states = await request('/api/v1/notification-reads', {
          method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ lookup_keys: batch }),
        });
        if (!states.response.ok || !Array.isArray(states.result?.notification_keys)
            || states.result.notification_keys.some(key => !batch.includes(key)))
          throw new Error('notification_state_incomplete');
        for (const key of states.result.notification_keys) readKeys.add(key);
      }
      if (refreshId !== sequence) return;
      // Requests can span an account switch in another tab. Never render a
      // mixed feed under the identity captured before the requests started.
      let confirmed;
      try { confirmed = await request('/api/v1/me'); }
      catch {
        if (refreshId !== sequence) return;
        clearFeed(); status.textContent = 'Не удалось подтвердить сеанс. Обновите уведомления заново.';
        return;
      }
      if (refreshId !== sequence) return;
      if (!confirmed.response.ok || confirmed.result?.profile?.id !== profile.id
          || confirmed.result?.profile?.role !== role || confirmed.result?.profile?.school_id !== profile.school_id) {
        clearFeed();
        status.textContent = 'Сеанс изменился. Обновите уведомления заново.';
        return;
      }
      const dismissed = new Set([...readKeys].filter(key => key.startsWith('dismissed:')).map(key => key.slice(10)));
      const updated = ordered.filter(item => !dismissed.has(item.id)).map(item => ({ ...item,
        isRead: item.kind === 'message' && item.is_read === true || readKeys.has(item.id) }));
      const partialChanged = partial !== incomplete;
      partial = incomplete;
      if (!silent || partialChanged || JSON.stringify(updated) !== JSON.stringify(feed)) { feed = updated; render(); }
      failures = partial ? Math.min(failures + 1, 3) : 0;
    } catch {
      if (refreshId !== sequence) return;
      // The session or one of its scoped reads may have failed after an
      // account switch. Do not retain the previous account's notification feed.
      const retryOwner = profileId;
      clearFeed();
      // Retain only the retry marker so a temporary outage can recover.
      profileId = retryOwner;
      setChatBadge(null);
      failures = Math.min(failures + 1, 3);
      status.textContent = 'Не удалось загрузить уведомления или подтвердить сеанс. Обновите список.';
    } finally { if (refreshId === sequence) scheduleRefresh(); }
  }

  open.addEventListener('click', async () => {
    panel.hidden = !panel.hidden;
    open.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) await refresh();
  });
  refreshButton.addEventListener('click', () => { void refresh(); });
  olderListingsButton.addEventListener('click', async () => {
    if (!profileId || !listingCursor || loadingListings) return;
    const owner = profileId, cursor = listingCursor;
    loadingListings = true; olderListingsButton.disabled = true;
    try {
      const result = await request('/api/v1/notifications/listings?before=' + encodeURIComponent(cursor));
      if (profileId !== owner) return;
      if (!result.response.ok || !Array.isArray(result.result?.listings)
          || (result.result.has_more === true && (typeof result.result.next_cursor !== 'string' || result.result.next_cursor === cursor)))
        throw Error('older_listings_unavailable');
      olderListings = [...new Map([...olderListings, ...latestListings, ...result.result.listings]
        .map(row => [row.id, row])).values()];
      listingsExpanded = true;
      listingCursor = result.result.has_more === true ? result.result.next_cursor : null;
      await refresh(true);
    } catch { if (profileId === owner) status.textContent = 'Не удалось загрузить старые объявления. Повторите попытку.'; }
    finally { loadingListings = false; olderListingsButton.disabled = false; }
  });
  olderButton.addEventListener('click', async () => {
    if (!profileId || !messageCursor || loadingOlder) return;
    const owner = profileId, cursor = messageCursor;
    loadingOlder = true; olderButton.disabled = true;
    try {
      const result = await request('/api/v1/notifications/messages?before=' + encodeURIComponent(cursor));
      if (profileId !== owner) return;
      if (!result.response.ok || !Array.isArray(result.result?.messages)
          || (result.result.has_more === true && (typeof result.result.next_cursor !== 'string' || result.result.next_cursor === cursor)))
        throw Error('older_messages_unavailable');
      olderMessages = [...new Map([...olderMessages, ...latestMessages, ...result.result.messages]
        .filter(row => row?.receiver_id === owner).map(row => [row.id, row])).values()];
      olderLoaded = true;
      messageCursor = result.result.has_more === true ? result.result.next_cursor : null;
      await refresh(true);
    } catch { if (profileId === owner) status.textContent = 'Не удалось загрузить старые сообщения. Повторите попытку.'; }
    finally { loadingOlder = false; olderButton.disabled = false; }
  });
  markAllButton?.addEventListener('click', async () => {
    if (bulkBusy || markAllButton.disabled) return;
    bulkBusy = true; markAllButton.disabled = true; clearButton && (clearButton.disabled = true);
    try { await mutate(() => markRead([...feed])); }
    finally { bulkBusy = false; if (clearButton) clearButton.disabled = feed.length === 0;
      markAllButton.disabled = !feed.some(item => !item.isRead); }
  });
  clearButton?.addEventListener('click', async () => {
    if (bulkBusy || clearButton.disabled) return;
    bulkBusy = true; clearButton.disabled = true; if (markAllButton) markAllButton.disabled = true;
    const selected = [...feed], owner = profileId;
    await mutate(async () => { try {
      // Dismissing a message must also persist its read state in the conversation.
      if (!await markRead(selected.filter(item => item.kind === 'message'), owner) || profileId !== owner) return;
      await saveKeys(selected.map(item => `dismissed:${item.id}`), owner);
      const dismissed = new Set(selected.map(item => item.id));
      feed = feed.filter(item => !dismissed.has(item.id)); render();
    }
    catch { status.textContent = 'Не удалось убрать уведомления. Попробуйте ещё раз.'; }
    finally { bulkBusy = false; clearButton.disabled = feed.length === 0;
      if (markAllButton) markAllButton.disabled = !feed.some(item => !item.isRead); } });
  });
  await refresh();
}

if (globalThis.document) void initializeNotifications();
