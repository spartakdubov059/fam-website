import './notifications.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function node(document, tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

export async function initializeMessages({ document = globalThis.document, fetchImpl = globalThis.fetch, timers = globalThis,
  requestTimeoutMs = 15000 } = {}) {
  const open = document?.getElementById('ruOpenMessages');
  const panel = document?.getElementById('ruMessages');
  const status = document?.getElementById('ruMessagesStatus');
  const list = document?.getElementById('ruMessageList');
  const form = document?.getElementById('ruMessageForm');
  const back = document?.getElementById('ruMessagesBack');
  const pendingButton = document?.getElementById('ruPendingMessages');
  if (!open || !panel || !status || !list || !form || !back || typeof fetchImpl !== 'function') return;

  let currentUser = null;
  let currentPeer = null;
  let currentListing = '';
  let draftPeer = null;
  const drafts = new Map();
  const sendAttempts = new Map();
  const retrySend = node(document, 'button', 'ru-message-send', 'Повторить предыдущую отправку');
  retrySend.type = 'button'; retrySend.hidden = true;
  form.append(retrySend);
  retrySend.addEventListener('click', () => {
    const attempt = sendAttempts.get(currentPeer + '|' + currentListing);
    if (attempt) void sendMessage(attempt.body);
  });
  let messages = [];
  let busy = false;
  let inboxPage = 0, inboxHasMore = false, inboxCursor = null, navigation = 0, refreshSequence = 0, sessionGeneration = 0;
  let displayed = [], displayedPage = 0, displayedMore = false, displayedCursor = null;
  let messageView = null;
  let pollTimer = null, polling = false, failures = 0, suspended = false, restorePanel = false, restoreThread = null;
  const readRequests = new Set();
  function notifyMessageRead() {
    const EventConstructor = document.defaultView?.Event || globalThis.Event;
    if (typeof EventConstructor === 'function' && typeof document.dispatchEvent === 'function')
      document.dispatchEvent(new EventConstructor('famru:message-read'));
  }
  const canPoll = () => typeof document.addEventListener === 'function' && !document.hidden
    && !suspended && !panel.hidden && !!currentUser && ['inbox', 'conversation'].includes(messageView) && !busy;
  function cancelPoll() {
    if (pollTimer !== null) timers.clearTimeout(pollTimer);
    pollTimer = null;
  }
  function schedulePoll() {
    cancelPoll();
    if (!canPoll() || polling) return;
    pollTimer = timers.setTimeout(() => { pollTimer = null; void pollConversation(); }, Math.min(300000, 30000 * 2 ** failures));
  }
  function clearPrivateView() {
    ++navigation;
    ++sessionGeneration;
    currentUser = null; currentPeer = null; currentListing = ''; draftPeer = null; messageView = null; messages = []; displayed = [];
    drafts.clear(); sendAttempts.clear();
    retrySend.hidden = true;
    inboxPage = displayedPage = 0; inboxHasMore = displayedMore = false;
    inboxCursor = displayedCursor = null;
    cancelPoll(); readRequests.clear(); list.replaceChildren(); form.hidden = true; back.hidden = true;
    const input = form.elements?.namedItem('body'); if (input) input.value = '';
  }
  function clearOnDeniedRead(response) {
    if (response.status !== 401 && response.status !== 403) return false;
    clearPrivateView();
    status.textContent = 'Сеанс изменился или доступ закрыт. Войдите заново.';
    return true;
  }
  const listingOf = item => !item?.listing_id ? '' : UUID.test(item.listing_id) ? item.listing_id : null;
  const belongsToThread = (item, peer, listing) => listingOf(item) === listing
    && ((item.sender_id === currentUser && item.receiver_id === peer)
      || (item.sender_id === peer && item.receiver_id === currentUser));
  async function pollConversation() {
    if (!canPoll() || polling) return;
    const generation = navigation, user = currentUser, peer = currentPeer, listing = currentListing, view = messageView;
    polling = true;
    try {
      const me = await json('/api/v1/me', { credentials: 'same-origin', cache: 'no-store' });
      if (generation !== navigation || !canPoll()) return;
      if (me.response.status === 401 || me.response.status === 403 || (me.response.ok && me.result?.profile?.id !== user)) {
        clearPrivateView(); status.textContent = 'Сеанс изменился. Откройте сообщения заново.'; return;
      }
      if (!me.response.ok || !UUID.test(me.result?.profile?.id || '')) throw Error();
      const next = await json(pageUrl(0, null, view === 'conversation' ? peer : null, listing), { credentials: 'same-origin', cache: 'no-store' });
      if (generation !== navigation || !canPoll()) return;
      if (clearOnDeniedRead(next.response)) return;
      if (!next.response.ok || !Array.isArray(next.result?.messages) || typeof next.result.has_more !== 'boolean') throw Error();
      if (view === 'inbox') {
        const latest = validMessages(next.result.messages);
        const latestIds = new Set(latest.map(item => item.id));
        const overlap = messages.some(item => latestIds.has(item.id));
        const gap = messages.length > 0 && latest.length > 0 && next.result.has_more && !overlap;
        const combined = gap ? latest : merge(latest, messages.filter(item => !latestIds.has(item.id)));
        const updates = new Map(latest.map(item => [item.id, item]));
        const refreshed = combined.map(item => updates.get(item.id) || item);
        if (JSON.stringify(refreshed) !== JSON.stringify(messages)) {
          messages = refreshed;
          if (gap || inboxPage === 0) {
            inboxPage = 0;
            inboxHasMore = next.result.has_more;
            inboxCursor = next.result.next_cursor || null;
          }
          showThreads();
        }
        failures = 0;
        return;
      }
      const latest = validMessages(next.result.messages).filter(item => belongsToThread(item, peer, listing)).reverse();
      const displayedIds = new Set(displayed.map(item => item.id));
      const gap = displayed.length > 0 && latest.length > 0 && next.result.has_more
        && !latest.some(item => displayedIds.has(item.id));
      // A new page with no overlap cannot be joined to the old history safely.
      // Start at the new cursor so the user can load the missing messages.
      const merged = gap ? latest : merge(displayed, latest);
      if (JSON.stringify(merged) !== JSON.stringify(displayed)) {
        renderConversation(merged, gap ? 0 : displayedPage, gap ? next.result.has_more : displayedMore || (displayedPage === 0 && next.result.has_more),
          peer, generation, !gap && displayedPage ? displayedCursor : next.result.next_cursor || null);
      }
      failures = 0;
    } catch { failures = Math.min(failures + 1, 4); }
    finally { polling = false; schedulePoll(); }
  }
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) cancelPoll(); else schedulePoll(); });
  document.addEventListener?.('famru:view-changed', () => {
    if (document.getElementById('mainContent')?.getAttribute('data-ru-active-view') !== 'messages') {
      ++navigation; cancelPoll(); panel.hidden = true; open.setAttribute('aria-expanded', 'false');
      currentPeer = null; currentListing = ''; messageView = null; displayed = []; list.replaceChildren();
    }
  });
  document.defaultView?.addEventListener?.('pagehide', () => {
    suspended = true; cancelPoll();
    restorePanel = !panel.hidden && !!currentUser;
    restoreThread = restorePanel && messageView === 'conversation' ? { peer: currentPeer, listing: currentListing } : null;
    ++navigation; ++refreshSequence;
    // Hidden panels and form values can also be retained in the back cache.
    const input = form.elements?.namedItem('body');
    if (draftPeer && input?.value) drafts.set(draftPeer, input.value);
    if (input) input.value = '';
    draftPeer = null; currentPeer = null; currentListing = ''; messageView = null;
    messages = []; displayed = []; inboxCursor = displayedCursor = null;
    inboxPage = displayedPage = 0; inboxHasMore = displayedMore = false;
    panel.hidden = true; open.setAttribute('aria-expanded', 'false');
    list.replaceChildren(); form.hidden = true; back.hidden = true; retrySend.hidden = true;
  });
  document.defaultView?.addEventListener?.('pageshow', async () => {
    suspended = false;
    if (!restorePanel) { schedulePoll(); return; }
    restorePanel = false;
    const user = currentUser, generation = navigation, thread = restoreThread;
    restoreThread = null;
    try {
      const me = await json('/api/v1/me', { credentials: 'same-origin', cache: 'no-store' });
      if (generation !== navigation || suspended) return;
      if (!me.response.ok || me.result?.profile?.id !== user) throw Error('session_changed');
      if (!await refresh() || generation !== navigation || suspended || currentUser !== user) return;
      panel.hidden = false; open.setAttribute('aria-expanded', 'true');
      if (thread?.peer) await showConversation(thread.peer, thread.listing);
      else showThreads();
    } catch {
      if (generation !== navigation || suspended) return;
      clearPrivateView(); status.textContent = 'Не удалось подтвердить сеанс. Откройте сообщения заново.';
    }
  });
  const pageUrl = (page, cursor, peer = null, listing = '') => {
    const params = new URLSearchParams();
    if (peer) { params.set('peer', peer); params.set('listing', listing || 'none'); }
    if (cursor) params.set('before', cursor);
    else params.set('page', String(page));
    return '/api/v1/messages?' + params;
  };
  const validMessages = items => items.filter(item => item && UUID.test(item.id || '')
    && (item.sender_id === null || UUID.test(item.sender_id || ''))
    && (item.receiver_id === null || UUID.test(item.receiver_id || ''))
    && !(item.sender_id === null && item.receiver_id === null)
    && (item.sender_id === currentUser || item.receiver_id === currentUser) && typeof item.body === 'string');
  const merge = (first, next) => [...new Map([...first, ...next].map(item => [item.id, item])).values()];
  const isLegacyOrphan = message => message && (message.sender_id === null || message.receiver_id === null)
    && (message.sender_id === currentUser || message.receiver_id === currentUser);
  const json = async (url, init) => {
    const controller = new AbortController();
    let timeout;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...init, signal: controller.signal });
          return { response, result: await response.json().catch(() => null) };
        })(),
        new Promise((_, reject) => {
          timeout = globalThis.setTimeout(() => {
            reject(new Error('message_request_timeout'));
            controller.abort();
          }, requestTimeoutMs);
        }),
      ]);
    } finally { globalThis.clearTimeout(timeout); }
  };

  function showThreads() {
    const generation = ++navigation;
    cancelPoll(); displayed = [];
    messageView = 'inbox';
    currentPeer = null; currentListing = '';
    back.hidden = true;
    form.hidden = true;
    list.replaceChildren();
    const peers = new Map();
    for (const message of messages) {
      if (isLegacyOrphan(message)) {
        const archiveKey = `legacy:${message.id}`;
        if (!peers.has(archiveKey)) peers.set(archiveKey, message);
        continue;
      }
      const peer = message.sender_id === currentUser ? message.receiver_id : message.sender_id;
      if (!UUID.test(peer || '') || listingOf(message) === null) continue;
      const key = peer + '|' + listingOf(message);
      if (!peers.has(key)) peers.set(key, message);
    }
    if (!peers.size) {
      list.append(node(document, 'p', 'ru-messages-status', 'Пока нет диалогов. Напишите автору объявления на доске.'));
      schedulePoll();
      return;
    }
    for (const [key, latest] of peers) {
      const [peer, listing = ''] = key.split('|');
      const archived = isLegacyOrphan(latest);
      const label = archived ? `Архив · аккаунт удалён · ${latest.body || 'Сообщение'}`
        : `${listing ? 'По объявлению' : 'Диалог'} · ${latest.body || 'Сообщение'}${latest.is_read === false && latest.receiver_id === currentUser ? ' · новое' : ''}`;
      const button = node(document, 'button', 'ru-message-dialog', label);
      button.type = 'button';
      button.addEventListener('click', () => archived ? showArchivedMessage(latest.id) : showConversation(peer, listing));
      list.append(button);
    }
    if (inboxHasMore) {
      const more = node(document, 'button', 'ru-message-dialog', 'Показать ещё диалоги');
      more.type = 'button';
      more.addEventListener('click', async () => {
        if (more.disabled) return;
        more.disabled = true;
        try {
          const next = await json(pageUrl(inboxPage + 1, inboxCursor), { credentials: 'same-origin', cache: 'no-store' });
          if (generation !== navigation) return;
          if (clearOnDeniedRead(next.response)) return;
          if (!next.response.ok || !Array.isArray(next.result?.messages) || typeof next.result.has_more !== 'boolean') throw Error();
          messages = merge(messages, validMessages(next.result.messages));
          inboxPage++; inboxHasMore = next.result.has_more; inboxCursor = next.result.next_cursor || null; showThreads();
        } catch { if (generation === navigation) status.textContent = 'Не удалось загрузить старые диалоги. Попробуйте ещё раз.'; }
        finally { more.disabled = false; }
      });
      list.append(more);
    }
    schedulePoll();
  }

  async function refresh() {
    const request = ++refreshSequence;
    let generation = navigation;
    const current = () => request === refreshSequence && generation === navigation;
    try {
      const me = await json('/api/v1/me', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      if (!current()) return false;
      if (me.response.status === 401 || me.response.status === 403) { clearPrivateView(); status.textContent = 'Войдите через Яндекс ID, чтобы читать сообщения.'; return false; }
      if (!me.response.ok || !UUID.test(me.result?.profile?.id || '')) throw new Error('profile_unavailable');
      if (currentUser && currentUser !== me.result.profile.id) { clearPrivateView(); generation = navigation; }
      currentUser = me.result.profile.id;
      const inbox = await json('/api/v1/messages', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      if (!current()) return false;
      if (clearOnDeniedRead(inbox.response)) return false;
      if (!inbox.response.ok || !Array.isArray(inbox.result?.messages)) throw new Error('messages_unavailable');
      messages = validMessages(inbox.result.messages);
      inboxPage = 0; inboxHasMore = inbox.result.has_more === true; inboxCursor = inbox.result.next_cursor || null;
      status.textContent = '';
      return true;
    } catch {
      if (current()) status.textContent = 'Не удалось загрузить сообщения. Попробуйте позже.';
      return false;
    }
  }

  async function showConversation(peer, listing = '') {
    if (!UUID.test(peer || '') || peer === currentUser || (listing && !UUID.test(listing))) return;
    const key = peer + '|' + listing;
    if (draftPeer !== key) {
      const input = form.elements?.namedItem('body');
      if (input) {
        if (draftPeer && input.value) drafts.set(draftPeer, input.value);
        else if (draftPeer) drafts.delete(draftPeer);
        input.value = drafts.get(key) || '';
        drafts.delete(key);
      }
      draftPeer = key;
    }
    const generation = ++navigation;
    cancelPoll(); failures = 0;
    currentPeer = peer; currentListing = listing;
    messageView = 'conversation';
    back.hidden = false;
    form.hidden = false;
    retrySend.hidden = !sendAttempts.has(key);
    list.replaceChildren();
    let conversation = messages.filter(item => belongsToThread(item, peer, listing))
      .sort((a, b) => Date.parse(a.created_at || '') - Date.parse(b.created_at || '')).slice(-100);
    let page = 0, hasMore = false, cursor = null;
    if (inboxHasMore || messages.length >= 100) {
      try {
        const result = await json(pageUrl(0, null, peer, listing), { credentials: 'same-origin', cache: 'no-store' });
        if (generation !== navigation) return;
        if (clearOnDeniedRead(result.response)) return;
        if (!result.response.ok || !Array.isArray(result.result?.messages) || typeof result.result.has_more !== 'boolean') throw Error();
        conversation = validMessages(result.result.messages).filter(item => belongsToThread(item, peer, listing)).reverse();
        hasMore = result.result.has_more;
        cursor = result.result.next_cursor || null;
      } catch {
        if (generation !== navigation) return;
        status.textContent = 'Не удалось загрузить историю диалога. Попробуйте открыть его снова.';
        return;
      }
    }
    renderConversation(conversation, page, hasMore, peer, generation, cursor);
  }

  function renderConversation(conversation, page, hasMore, peer, generation, cursor) {
    displayed = conversation; displayedPage = page; displayedMore = hasMore; displayedCursor = cursor;
    list.replaceChildren();
    if (hasMore && (cursor || page < 10000)) {
      const older = node(document, 'button', 'ru-message-dialog', 'Более ранние сообщения');
      older.type = 'button';
      older.addEventListener('click', async () => {
        if (older.disabled) return;
        older.disabled = true;
        try {
          const next = await json(pageUrl(page + 1, cursor, peer, currentListing), { credentials: 'same-origin', cache: 'no-store' });
          if (generation !== navigation) return;
          if (clearOnDeniedRead(next.response)) return;
          if (!next.response.ok || !Array.isArray(next.result?.messages) || typeof next.result.has_more !== 'boolean') throw Error();
          const olderMessages = validMessages(next.result.messages).filter(item => belongsToThread(item, peer, currentListing)).reverse();
          renderConversation(merge(olderMessages, displayed), page + 1, next.result.has_more, peer, generation, next.result.next_cursor || null);
        } catch { if (generation === navigation) status.textContent = 'Не удалось загрузить ранние сообщения. Попробуйте ещё раз.'; }
        finally { older.disabled = false; }
      });
      list.append(older);
    }
    for (const message of conversation) {
      const bubble = node(document, 'div', 'ru-message-bubble', message.body);
      bubble.dataset.own = String(message.sender_id === currentUser);
      list.append(bubble);
      if (message.receiver_id === currentUser && message.is_read !== true && !readRequests.has(message.id)) {
        readRequests.add(message.id);
        void fetchImpl(`/api/v1/messages/${message.id}/read`, { method: 'PATCH', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
          .then(response => { if (!response.ok) readRequests.delete(message.id); else notifyMessageRead(); }).catch(() => readRequests.delete(message.id));
      }
    }
    if (!conversation.length) list.append(node(document, 'p', 'ru-messages-status', 'История пуста. Напишите первое сообщение.'));
    status.textContent = 'Диалог защищён школьными ограничениями доступа; отправка проходит проверку безопасности.';
    schedulePoll();
  }

  async function showPending(before = null, previous = []) {
    const generation = ++navigation;
    cancelPoll(); currentPeer = null; currentListing = ''; messageView = 'pending'; displayed = [];
    back.hidden = false; form.hidden = true; list.replaceChildren();
    status.textContent = 'Загружаем ваши сообщения на проверке…';
    try {
      const url = '/api/v1/messages/pending' + (before ? '?before=' + encodeURIComponent(before) : '');
      const result = await json(url, { credentials: 'same-origin', cache: 'no-store' });
      if (generation !== navigation) return;
      if (clearOnDeniedRead(result.response)) return;
      if (!result.response.ok || !Array.isArray(result.result?.messages) || typeof result.result.has_more !== 'boolean') throw Error();
      if (result.result.owner_id !== currentUser) {
        clearPrivateView(); status.textContent = 'Сеанс изменился. Откройте сообщения заново.'; return;
      }
      const own = result.result.messages.filter(item => item && UUID.test(item.id || '')
        && item.sender_id === currentUser && UUID.test(item.receiver_id || '')
        && listingOf(item) !== null && typeof item.body === 'string');
      const rows = merge(previous, own);
      for (const item of rows) {
        const card = node(document, 'article', 'ru-message-dialog');
        card.append(node(document, 'p', 'ru-messages-status', 'Ожидает проверки · ' + item.body));
        card.append(node(document, 'small', 'ru-note', 'Номер сообщения: ' + item.id));
        const chat = node(document, 'button', 'ru-message-dialog', 'Открыть диалог');
        chat.type = 'button';
        chat.addEventListener('click', async () => {
          await showConversation(item.receiver_id, listingOf(item));
          if (currentPeer === item.receiver_id && currentListing === listingOf(item)
              && !displayed.some(message => message.id === item.id))
            status.textContent = 'Сообщение ожидает проверки. Получатель увидит его после одобрения.';
        });
        card.append(chat); list.append(card);
      }
      status.textContent = rows.length ? 'Эти сообщения видны только вам до одобрения.' : 'Сообщений на проверке нет.';
      if (result.result.has_more && result.result.next_cursor) {
        const more = node(document, 'button', 'ru-message-dialog', 'Показать ещё');
        more.type = 'button';
        more.addEventListener('click', () => { if (!more.disabled) { more.disabled = true; void showPending(result.result.next_cursor, rows); } });
        list.append(more);
      }
      const results = node(document, 'button', 'ru-message-dialog', 'Результаты проверки');
      results.type = 'button'; results.addEventListener('click', () => { void showReviewResults(); }); list.append(results);
      const reload = node(document, 'button', 'ru-message-dialog', 'Обновить статус');
      reload.type = 'button'; reload.addEventListener('click', () => { void showPending(); }); list.append(reload);
    } catch {
      if (generation === navigation) {
        status.textContent = 'Не удалось загрузить сообщения на проверке.';
        const retry = node(document, 'button', 'ru-message-dialog', 'Повторить');
        retry.type = 'button'; retry.addEventListener('click', () => { void showPending(); }); list.append(retry);
      }
    }
  }

  async function showReviewResults(before = null, previous = []) {
    const generation = ++navigation;
    cancelPoll(); currentPeer = null; currentListing = ''; messageView = 'review-results'; displayed = [];
    back.hidden = false; form.hidden = true; list.replaceChildren();
    status.textContent = 'Загружаем результаты проверки…';
    try {
      const url = '/api/v1/messages/review-results' + (before ? '?before=' + encodeURIComponent(before) : '');
      const result = await json(url, { credentials: 'same-origin', cache: 'no-store' });
      if (generation !== navigation) return;
      if (clearOnDeniedRead(result.response)) return;
      if (result.response.ok && result.result?.owner_id !== currentUser) {
        clearPrivateView(); status.textContent = 'Сеанс изменился. Откройте сообщения заново.'; return;
      }
      if (!result.response.ok || !Array.isArray(result.result?.results) || typeof result.result.has_more !== 'boolean') throw Error();
      const rows = [...previous, ...result.result.results.filter(item => UUID.test(item?.message_id || ''))];
      for (const row of rows) {
        const date = Date.parse(row.created_at || '');
        const label = Number.isFinite(date) ? new Date(date).toLocaleString('ru-RU') : '';
        list.append(node(document, 'article', 'ru-message-dialog', 'Отклонено · ' + label + ' · ' + row.message_id));
      }
      status.textContent = rows.length ? 'Отклонённые сообщения не доставлены получателю.' : 'Отклонённых сообщений нет.';
      if (result.result.has_more && result.result.next_cursor) {
        const more = node(document, 'button', 'ru-message-dialog', 'Показать ещё');
        more.type = 'button'; more.addEventListener('click', () => { if (!more.disabled) { more.disabled = true; void showReviewResults(result.result.next_cursor, rows); } });
        list.append(more);
      }
      const pending = node(document, 'button', 'ru-message-dialog', 'Сообщения на проверке');
      pending.type = 'button'; pending.addEventListener('click', () => { void showPending(); }); list.append(pending);
    } catch {
      if (generation === navigation) {
        status.textContent = 'Не удалось загрузить результаты проверки.';
        const retry = node(document, 'button', 'ru-message-dialog', 'Повторить');
        retry.type = 'button'; retry.addEventListener('click', () => { void showReviewResults(); }); list.append(retry);
      }
    }
  }

  pendingButton?.addEventListener('click', async () => {
    panel.hidden = false; open.setAttribute('aria-expanded', 'true');
    if (await refresh()) await showPending();
  });

  async function showArchivedMessage(messageId) {
    ++navigation;
    cancelPoll(); displayed = []; messageView = null;
    const message = messages.find(item => item.id === messageId && isLegacyOrphan(item));
    if (!message) return showThreads();
    currentPeer = null; currentListing = '';
    back.hidden = false;
    form.hidden = true;
    list.replaceChildren();
    list.append(node(document, 'p', 'ru-messages-status', 'Архив сообщения. Собеседник удалил аккаунт; отвечать в этой записи нельзя.'));
    const bubble = node(document, 'div', 'ru-message-bubble', message.body);
    bubble.dataset.own = String(message.sender_id === currentUser);
    list.append(bubble);
    if (message.receiver_id === currentUser && message.is_read !== true) {
      void fetchImpl(`/api/v1/messages/${message.id}/read`, { method: 'PATCH', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
        .then(response => { if (response.ok) notifyMessageRead(); }).catch(() => {});
    }
    status.textContent = 'Старая переписка показана отдельно и не объединяется с другими удалёнными аккаунтами.';
  }

  document.addEventListener?.('famru:open-message', async event => {
    const peer = event?.detail?.peerId, listing = event?.detail?.listingId ?? '';
    const pendingId = event?.detail?.pendingMessageId;
    if (typeof peer !== 'string' || !UUID.test(peer) || (listing && !UUID.test(listing))) return;
    const generation = ++navigation;
    panel.hidden = false; open.setAttribute('aria-expanded', 'true');
    if (await refresh() && generation === navigation && peer !== currentUser) {
      await showConversation(peer, listing);
      if (currentPeer === peer && currentListing === listing && UUID.test(pendingId || '')
          && !displayed.some(message => message.id === pendingId))
        status.textContent = 'Сообщение ожидает проверки. Получатель увидит его после одобрения.';
      panel.scrollIntoView?.({ block: 'start' });
    }
  });

  open.addEventListener('click', async () => {
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    if (await refresh()) showThreads();
    else if (status.textContent.startsWith('Войдите')) {
      const link = document.createElement('a'); link.className = 'ru-auth-link'; link.href = '/auth/yandex/start'; link.textContent = 'Войти через Яндекс ID'; list.replaceChildren(link);
    }
  });
  back.addEventListener('click', () => showThreads());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const input = form.elements.namedItem('body');
    await sendMessage(String(input?.value || '').trim());
  });
  async function sendMessage(body) {
    if (busy || !currentPeer || !currentUser) return;
    const input = form.elements.namedItem('body');
    if (!body || body.length > 1000) return;
    const peer = currentPeer, listing = currentListing, key = peer + '|' + listing, user = currentUser, generation = navigation, session = sessionGeneration;
    const sameConversation = () => currentPeer === peer && currentListing === listing && currentUser === user && navigation === generation;
    let attempt = sendAttempts.get(key);
    if (attempt && attempt.body !== body) {
      retrySend.hidden = false;
      status.textContent = 'Предыдущая отправка не подтверждена. Повторите её кнопкой ниже. Новый черновик сохранится.';
      return;
    }
    if (!attempt) {
      const id = globalThis.crypto?.randomUUID?.();
      if (!id || sendAttempts.size >= 100) {
        status.textContent = 'Безопасная отправка сейчас недоступна. Проверьте диалоги.';
        return;
      }
      attempt = { id, body };
      sendAttempts.set(key, attempt);
    }
    busy = true;
    const button = form.querySelector('button[type="submit"]'); if (button) button.disabled = true;
    try {
      const sent = await json('/api/v1/messages', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ submission_id: attempt.id, receiver_id: peer, body, ...(listing ? { listing_id: listing } : {}) }) });
      // Authentication and rate limits can reject a retry after the first
      // request committed. Keep its ID until the outcome is confirmed.
      const definiteRejection = !attempt.uncertain && sent.response.status === 400
        && ['invalid_message', 'invalid_text', 'personal_contact_data', 'unsafe_content'].includes(sent.result?.code);
      if (currentUser === user && sessionGeneration === session && (sent.response.ok && sent.result?.ok || definiteRejection)) {
        sendAttempts.delete(key);
        if (sameConversation()) retrySend.hidden = true;
      } else if (!sent.response.ok || !sent.result?.ok) {
        attempt.uncertain = true;
      }
      if (sent.response.ok && sent.result?.ok && currentUser === user && sessionGeneration === session) {
        // A successful send may finish after navigation. Remove only the
        // matching draft for this recipient, preserving any newer text.
        if (String(drafts.get(key) || '').trim() === body) drafts.delete(key);
        if (draftPeer === key && String(input.value || '').trim() === body) input.value = '';
      }
      if (!sameConversation()) return;
      if (!sent.response.ok || !sent.result?.ok) {
        if (sendAttempts.has(key)) retrySend.hidden = false;
        status.textContent = sent.response.status === 409 ? 'Повторная отправка не подтверждена. Проверьте диалог.'
          : sent.response.status === 429 ? 'Достигнут лимит сообщений. Попробуйте позже.'
          : sent.result?.status === 'pending' ? 'Сообщение не отправлено: проверка безопасности недоступна.' : 'Не удалось отправить сообщение. Проверьте диалог перед повтором.';
        return;
      }
      if (sent.result.status === 'pending') {
        const refreshed = await refresh();
        if (!sameConversation()) return;
        if (refreshed) await showConversation(peer, listing);
        if (currentPeer === peer && currentUser === user && navigation === generation + (refreshed ? 1 : 0))
          status.textContent = 'Сообщение передано администратору школы на проверку. Получатель увидит его после одобрения.';
        return;
      }
      if (await refresh() && sameConversation()) await showConversation(peer, listing);
    } catch { attempt.uncertain = true; if (sameConversation()) {
      retrySend.hidden = false;
      status.textContent = 'Нет подтверждения от сервера. Повторная отправка использует тот же текст.';
    } }
    finally { busy = false; if (button) button.disabled = false; schedulePoll(); }
  }
}

if (globalThis.document) void initializeMessages();
