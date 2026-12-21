import { initializeMessages } from './messages.js';

const MAX_PUBLIC_LISTINGS = 100;
const BOARD_CATEGORIES = ['Все', 'Вещи', 'Услуги', 'Творчество', 'Учёба', 'Афиша'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let messagesInitialized = false;
const boardLoads = new WeakMap();
const boardRequests = new WeakMap();
const boardSearchTimers = new WeakMap();
const boardLifecycles = new WeakMap();

// A restored browser page can belong to a different session or school.
// Discard the old DOM and pending reads before the page enters the back cache.
function bindBoardLifecycle(root, document, options) {
  const existing = boardLifecycles.get(root);
  if (existing) { existing.options = options; return; }
  const view = document?.defaultView;
  if (typeof view?.addEventListener !== 'function') return;
  const state = { options, suspended: false };
  boardLifecycles.set(root, state);
  view.addEventListener('pagehide', () => {
    state.suspended = true;
    boardLoads.set(root, (boardLoads.get(root) ?? 0) + 1);
    boardRequests.get(root)?.abort();
    clearTimeout(boardSearchTimers.get(root));
    for (const dialog of root.querySelectorAll?.('dialog[open]') ?? []) dialog.close?.();
    root.replaceChildren();
  });
  view.addEventListener('pageshow', () => {
    if (!state.suspended) return;
    state.suspended = false;
    void loadPublicBoard(state.options);
  });
}

function formatVisibleCount(count) {
  const lastTwo = count % 100;
  const last = count % 10;
  const noun = last === 1 && lastTwo !== 11 ? 'материал'
    : [2, 3, 4].includes(last) && !(lastTwo >= 12 && lastTwo <= 14) ? 'материала' : 'материалов';
  return `${count === 1 ? 'Показан' : 'Показано'} ${count} ${noun}.`;
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function loadMyEventRegistrations(fetchImpl, signal) {
  try {
    const registrations = new Map(), cursors = new Set();
    let before = null;
    for (let page = 0; page < 1000; page++) {
      const response = await fetchImpl('/api/v1/event-registrations' + (before ? '?before=' + encodeURIComponent(before) : ''), {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal,
      });
      if (response.status === 401 && page === 0) return { state: 'guest', registrations: new Map() };
      if (!response.ok) break;
      const result = await response.json();
      if (!result?.ok || !Array.isArray(result.registrations)) break;
      for (const row of result.registrations) {
        if (!row || !UUID.test(row.event_id || '') || typeof row.status !== 'string' || registrations.has(row.event_id))
          throw Error('invalid registration page');
        registrations.set(row.event_id, row);
      }
      if (result.has_more !== true) return { state: 'authenticated', registrations };
      if (!UUID.test(result.next_cursor || '') || cursors.has(result.next_cursor)
          || result.registrations.at(-1)?.event_id !== result.next_cursor) break;
      before = result.next_cursor;
      cursors.add(before);
    }
    return { state: 'unavailable', registrations: new Map() };
  } catch {
    return { state: 'unavailable', registrations: new Map() };
  }
}

async function loadMyFavorites(fetchImpl, signal, listingIds) {
  try {
    const ids = Array.isArray(listingIds) ? [...new Set(listingIds.filter(id => typeof id === 'string' && UUID.test(id)))] : null;
    if (ids && ids.length > 100) return { state: 'unavailable', ids: new Set() };
    const response = await fetchImpl(ids ? '/api/v1/favorites/lookup' : '/api/v1/favorites', {
      method: ids ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal,
      headers: ids ? { accept: 'application/json', 'content-type': 'application/json' } : { accept: 'application/json' },
      ...(ids ? { body: JSON.stringify({ listing_ids: ids }) } : {}),
    });
    if (response.status === 401) return { state: 'guest', ids: new Set() };
    if (!response.ok) return { state: 'unavailable', ids: new Set() };
    const result = await response.json();
    if (!result?.ok || !Array.isArray(result.favorite_ids)
        || (ids && result.favorite_ids.some(id => !ids.includes(id)))) return { state: 'unavailable', ids: new Set() };
    return { state: 'authenticated', ids: new Set(result.favorite_ids.filter(id => typeof id === 'string' && UUID.test(id))) };
  } catch { return { state: 'unavailable', ids: new Set() }; }
}

async function loadMyActiveListingIds(fetchImpl, signal, listingIds) {
  try {
    const ids = [...new Set(listingIds.filter(id => typeof id === 'string' && UUID.test(id)))];
    if (!ids.length || ids.length > MAX_PUBLIC_LISTINGS) return new Set();
    const response = await fetchImpl('/api/v1/me/listings/lookup', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ listing_ids: ids }),
    });
    if (!response.ok) return new Set();
    const result = await response.json();
    return result?.ok && Array.isArray(result.listing_ids) && result.listing_ids.every(id => ids.includes(id))
      ? new Set(result.listing_ids) : new Set();
  } catch { return new Set(); }
}

function addOwnListingDeleteControl({ card, listing, document, fetchImpl, ownListingIds, confirmImpl }) {
  if (!UUID.test(listing.id) || !ownListingIds.has(listing.id)) return;
  const actions = element(document, 'div', 'ru-own-listing-actions');
  const button = element(document, 'button', 'ru-own-listing-delete', 'Удалить своё объявление');
  button.type = 'button';
  const status = element(document, 'p', 'ru-own-listing-status', '');
  status.setAttribute('role', 'status');
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy) return;
    if (typeof confirmImpl !== 'function') { status.textContent = 'Удаление недоступно в этом браузере.'; return; }
    if (!confirmImpl(`Удалить объявление «${listing.title || 'Без названия'}»? Его нельзя будет восстановить.`)) return;
    busy = true; button.disabled = true; status.textContent = '';
    try {
      const response = await fetchImpl(`/api/v1/listings/${listing.id}`, {
        method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      });
      const result = await response.json().catch(() => null);
      if (response.status === 401) status.textContent = 'Сеанс завершён. Войдите, чтобы удалить объявление.';
      else if (response.status === 403) status.textContent = 'Удаление доступно только владельцу обычного аккаунта.';
      else if (!response.ok || result?.deleted !== true) status.textContent = 'Не удалось удалить объявление. Обновите страницу и попробуйте ещё раз.';
      else {
        ownListingIds.delete(listing.id);
        status.textContent = result.image_cleanup === 'queued' ? 'Объявление удалено; фото будет очищено позже.' : 'Объявление удалено.';
        button.textContent = 'Удалено';
        card.hidden = true;
      }
    } catch {
      status.textContent = 'Нет связи с сервером. Объявление не удалено.';
    } finally {
      busy = false;
      if (ownListingIds.has(listing.id)) button.disabled = false;
    }
  });
  actions.append(button, status);
  card.append(actions);
}

function addFavoriteControl({ card, listing, document, fetchImpl, favorites, location, onChange = () => {} }) {
  if (!UUID.test(listing.id)) return;
  const actions = element(document, 'div', 'ru-favorite-actions');
  const button = element(document, 'button', 'ru-favorite-toggle', '');
  button.type = 'button';
  const status = element(document, 'p', 'ru-favorite-status', '');
  status.setAttribute('role', 'status');
  let busy = false;
  const update = () => {
    button.disabled = busy || favorites.state === 'unavailable';
    button.textContent = favorites.state === 'unavailable' ? 'Избранное недоступно'
      : favorites.ids.has(listing.id) ? 'Убрать из избранного'
        : favorites.state === 'guest' ? 'Войти и добавить в избранное' : 'В избранное';
    button.setAttribute('aria-pressed', String(favorites.ids.has(listing.id)));
  };
  button.addEventListener('click', async () => {
    if (busy || favorites.state === 'unavailable') return;
    if (favorites.state === 'guest') { location?.assign?.('/auth/yandex/start'); return; }
    busy = true; status.textContent = ''; update();
    const favorited = !favorites.ids.has(listing.id);
    try {
      const response = await fetchImpl(`/api/v1/listings/${listing.id}/favorite`, {
        method: favorited ? 'PUT' : 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      });
      const result = await response.json().catch(() => null);
      if (response.status === 401) {
        favorites.state = 'guest';
        status.textContent = 'Сеанс завершён. Войдите, чтобы изменить избранное.';
      } else if (!response.ok || result?.favorited !== favorited) {
        status.textContent = 'Не удалось обновить избранное. Попробуйте позже.';
      } else {
        if (favorited) favorites.ids.add(listing.id); else favorites.ids.delete(listing.id);
        status.textContent = favorited ? 'Добавлено в избранное.' : 'Удалено из избранного.';
        onChange();
      }
    } catch { status.textContent = 'Нет связи с сервером. Попробуйте ещё раз.'; }
    finally { busy = false; update(); }
  });
  update();
  actions.append(button, status);
  card.append(actions);
}

function addListingContactForm({ card, listing, document, fetchImpl, favorites, location }) {
  if (!UUID.test(listing.id)) return;
  const form = document.createElement('form');
  form.className = 'ru-contact-form';
  const input = document.createElement('textarea');
  input.name = 'body'; input.maxLength = 1000; input.required = true;
  input.placeholder = 'Сообщение автору'; input.setAttribute('aria-label', 'Сообщение автору объявления');
  const submit = element(document, 'button', 'ru-contact-submit', 'Написать автору');
  submit.type = 'submit';
  const status = element(document, 'p', 'ru-contact-status', '');
  status.setAttribute('role', 'status');
  const openChat = element(document, 'button', 'ru-contact-open', 'Открыть диалог');
  openChat.type = 'button'; openChat.hidden = true;
  let peer = null, pendingId = null, busy = false;
  openChat.addEventListener('click', () => {
    const EventConstructor = document.defaultView?.CustomEvent || globalThis.CustomEvent;
    if (!UUID.test(peer || '') || typeof EventConstructor !== 'function') return;
    document.dispatchEvent(new EventConstructor('famru:open-message', { detail: { peerId: peer, listingId: listing.id, pendingMessageId: pendingId } }));
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const body = input.value.trim();
    if (busy || !body || body.length > 1000) return;
    if (favorites.state === 'guest') { location?.assign?.('/auth/yandex/start'); return; }
    if (favorites.state !== 'authenticated') { status.textContent = 'Отправка сейчас недоступна.'; return; }
    busy = true; submit.disabled = true; status.textContent = ''; openChat.hidden = true; peer = null; pendingId = null;
    try {
      const response = await fetchImpl(`/api/v1/listings/${listing.id}/contact`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ body }),
      });
      const result = await response.json().catch(() => null);
      if (response.status === 401) {
        favorites.state = 'guest'; status.textContent = 'Сеанс завершён. Войдите, чтобы написать.';
      } else if (response.status === 429) {
        status.textContent = 'Слишком много сообщений. Подождите минуту и попробуйте снова.';
      } else if (response.status === 503 && result?.status === 'pending') {
        status.textContent = 'Сообщение не отправлено: проверка безопасности временно недоступна.';
      } else if (!response.ok || !result?.ok) {
        status.textContent = response.status === 404 ? 'Объявление или его автор больше недоступны.' : 'Не удалось отправить сообщение. Проверьте текст и попробуйте позже.';
      } else {
        input.value = '';
        if (result.status === 'pending') {
          status.textContent = 'Сообщение ожидает проверки. Получатель увидит его после одобрения.';
          pendingId = UUID.test(result.id || '') ? result.id : null;
        } else status.textContent = 'Сообщение отправлено.';
        if (['approved', 'pending'].includes(result.status) && UUID.test(result.peer_id || '')) {
          peer = result.peer_id; openChat.hidden = false;
        }
      }
    } catch { status.textContent = 'Нет связи с сервером. Попробуйте ещё раз.'; }
    finally { busy = false; submit.disabled = false; }
  });
  form.append(input, submit, status, openChat); card.append(form);
}

function formatEventTime(listing) {
  const parts = [];
  if (typeof listing.event_date === 'string' && listing.event_date) parts.push(listing.event_date);
  if (typeof listing.event_time === 'string' && listing.event_time) parts.push(listing.event_time);
  return parts.join(' · ');
}

function createListingDetailsDialog({ document }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'ruListingDetails';
  dialog.className = 'modal listing-details-modal ru-listing-details';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'ruListingDetailsTitle');

  const panel = element(document, 'div', 'modal-content listing-details-content', '');
  const header = element(document, 'div', 'listing-detail-header', '');
  const title = element(document, 'h2', '', 'Объявление');
  title.id = 'ruListingDetailsTitle';
  const close = element(document, 'button', 'listing-detail-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть подробности объявления');
  const body = element(document, 'div', '', '');
  body.id = 'ruListingDetailsBody';
  header.append(title, close);
  panel.append(header, body);
  dialog.append(panel);

  let opener = null;
  const closeDialog = () => {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.open = false;
  };
  close.addEventListener('click', closeDialog);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) closeDialog();
  });
  dialog.addEventListener('close', () => { opener?.focus?.(); });

  const open = (listing, trigger) => {
    opener = trigger;
    title.textContent = listing.title || 'Объявление';
    body.replaceChildren();

    if (listing.photo_url === `/api/v1/listings/${listing.id}/photo`) {
      const photo = document.createElement('img');
      photo.className = 'listing-detail-image';
      photo.src = listing.photo_url;
      photo.alt = `Фото: ${listing.title || 'объявление'}`;
      photo.loading = 'lazy';
      photo.decoding = 'async';
      photo.referrerPolicy = 'no-referrer';
      body.append(photo);
    } else {
      const placeholder = element(document, 'div', 'listing-detail-photo-placeholder', '');
      placeholder.setAttribute('role', 'status');
      placeholder.append(element(document, 'strong', '', 'Фотография не добавлена'));
      placeholder.append(element(document, 'span', '', 'К объявлению пока нет одобренного фото.'));
      body.append(placeholder);
    }

    const price = element(document, 'p', 'listing-detail-price', '');
    price.textContent = globalThis.FAMPrice?.formatListingPrice?.(listing.price_text || 'Бесплатно')
      || listing.price_text || 'Бесплатно';
    body.append(price);

    const meta = [listing.category];
    const created = Date.parse(listing.created_at || '');
    if (Number.isFinite(created)) {
      meta.push(new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' }).format(created));
    }
    if (listing.is_event === true && listing.event_date) {
      const eventDate = Date.parse(`${listing.event_date}T00:00:00Z`);
      meta.push(Number.isFinite(eventDate)
        ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' }).format(eventDate)
        : listing.event_date);
    }
    if (listing.is_event === true && typeof listing.event_time === 'string' && listing.event_time) {
      meta.push(listing.event_time.slice(0, 5));
    }
    const metaLine = element(document, 'div', 'listing-detail-meta', meta.filter(value => typeof value === 'string' && value).join(' · '));
    if (metaLine.textContent) body.append(metaLine);

    body.append(element(document, 'h3', 'listing-detail-description-title', 'Описание'));
    body.append(element(document, 'p', 'listing-detail-description', listing.description || 'Описание не добавлено.'));
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    close.focus?.();
  };

  return { dialog, open };
}

// Fetch again under the current session. A notification can outlive a listing
// or the recipient's school membership.
export async function openNotifiedListing({ id, document, fetchImpl, trigger }) {
  if (!UUID.test(id || '') || !document?.body || typeof fetchImpl !== 'function')
    throw new Error('listing_unavailable');
  const response = await fetchImpl('/api/v1/listings/' + id, {
    credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
  });
  const result = await response.json();
  if (!response.ok || !result?.ok || result.listing?.id !== id) throw new Error('listing_unavailable');
  const details = createListingDetailsDialog({ document });
  details.dialog.id = 'ruNotifiedListingDetails';
  const title = details.dialog.querySelector('#ruListingDetailsTitle');
  title.id = 'ruNotifiedListingDetailsTitle';
  details.dialog.setAttribute('aria-labelledby', title.id);
  details.dialog.querySelector('#ruListingDetailsBody').removeAttribute('id');
  details.dialog.addEventListener('close', () => details.dialog.remove(), { once: true });
  const view = document.defaultView;
  const discard = () => {
    if (details.dialog.open) details.dialog.close?.();
    details.dialog.remove();
  };
  view?.addEventListener?.('pagehide', discard, { once: true });
  details.dialog.addEventListener('close', () => view?.removeEventListener?.('pagehide', discard), { once: true });
  document.body.append(details.dialog);
  try { details.open(result.listing, trigger); }
  catch (error) { details.dialog.remove(); throw error; }
}

function addEventRegistrationControls({ card, listing, document, fetchImpl, session, location }) {
  if (!listing.is_event || !UUID.test(listing.id)) return;
  const details = formatEventTime(listing);
  if (details) card.append(element(document, 'p', 'ru-listing-event-time', details));
  if (listing.event_type === 'limited' && Number.isInteger(listing.max_seats) && listing.max_seats > 0) {
    card.append(element(document, 'p', 'ru-listing-event-seats', `Мест всего: ${listing.max_seats}`));
    const capacityStatus = element(document, 'p', 'ru-listing-event-occupancy', '');
    capacityStatus.setAttribute('role', 'status');
    capacityStatus.setAttribute('aria-live', 'polite');
    const capacityButton = element(document, 'button', 'ru-event-capacity-check', 'Проверить свободные места');
    capacityButton.type = 'button';
    let checkingCapacity = false;
    capacityButton.addEventListener('click', async () => {
      if (checkingCapacity) return;
      checkingCapacity = true; capacityButton.disabled = true;
      capacityStatus.textContent = 'Проверяем занятость…';
      try {
        const response = await fetchImpl(`/api/v1/listings/${listing.id}/occupancy`, {
          method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
        });
        const result = await response.json().catch(() => null);
        if (response.status === 404) capacityStatus.textContent = 'Мероприятие больше недоступно.';
        else if (!response.ok || result?.ok !== true || !Number.isSafeInteger(result.taken) || result.taken < 0 || result.taken > listing.max_seats) {
          capacityStatus.textContent = 'Не удалось проверить свободные места.';
        } else {
          capacityStatus.textContent = `Свободно: ${listing.max_seats - result.taken} из ${listing.max_seats} мест.`;
        }
      } catch { capacityStatus.textContent = 'Нет связи с сервером. Число свободных мест не подтверждено.'; }
      finally { checkingCapacity = false; capacityButton.disabled = false; }
    });
    card.append(capacityButton, capacityStatus);
  }

  const actions = element(document, 'div', 'ru-event-actions');
  const status = element(document, 'p', 'ru-event-action-status', '');
  status.setAttribute('role', 'status');
  const register = element(document, 'button', 'ru-event-register', '');
  register.type = 'button';
  const cancel = element(document, 'button', 'ru-event-cancel', 'Отменить запись');
  cancel.type = 'button';
  let busy = false;

  const current = () => session.registrations.get(listing.id);
  const updateControls = () => {
    const registration = current();
    cancel.hidden = !registration || !['pending', 'confirmed'].includes(registration.status);
    if (session.state === 'unavailable') {
      register.textContent = 'Запись недоступна'; register.disabled = true;
    } else if (registration?.status === 'pending') {
      register.textContent = 'Заявка отправлена'; register.disabled = true;
    } else if (registration?.status === 'confirmed') {
      register.textContent = 'Вы записаны'; register.disabled = true;
    } else if (session.state === 'guest') {
      register.textContent = 'Войти и записаться'; register.disabled = false;
    } else {
      register.textContent = listing.event_type === 'request' ? 'Подать заявку' : 'Записаться';
      register.disabled = false;
    }
    cancel.disabled = busy;
    if (busy) register.disabled = true;
  };

  register.addEventListener('click', async () => {
    if (busy) return;
    if (session.state === 'guest') {
      location?.assign?.('/auth/yandex/start');
      return;
    }
    if (session.state !== 'authenticated') return;
    busy = true; status.textContent = ''; updateControls();
    try {
      const response = await fetchImpl(`/api/v1/listings/${listing.id}/registrations`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      });
      let result = {};
      try { result = await response.json(); } catch { /* use the HTTP status */ }
      if (response.status === 401) {
        session.state = 'guest';
        status.textContent = 'Сеанс завершён. Войдите, чтобы продолжить.';
      } else if (response.status === 409 && result.error === 'no_seats_available') {
        status.textContent = 'Свободных мест больше нет.';
      } else if (response.status === 409 && result.error === 'already_registered') {
        status.textContent = 'Вы уже записаны на это мероприятие.';
      } else if (response.status === 403 && result.error === 'organizer_cannot_register') {
        status.textContent = 'Организатор не может записаться на своё мероприятие.';
      } else if (!response.ok || !result?.registration) {
        status.textContent = 'Не удалось отправить запись. Попробуйте позже.';
      } else {
        session.registrations.set(listing.id, result.registration);
        status.textContent = result.registration.status === 'pending' ? 'Заявка отправлена организатору.' : 'Вы записаны на мероприятие.';
      }
    } catch {
      status.textContent = 'Нет связи с сервером. Попробуйте ещё раз.';
    } finally {
      busy = false; updateControls();
    }
  });

  cancel.addEventListener('click', async () => {
    if (busy) return;
    busy = true; status.textContent = ''; updateControls();
    try {
      const response = await fetchImpl(`/api/v1/listings/${listing.id}/registrations/me`, {
        method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      });
      if (response.status === 401) {
        session.state = 'guest';
        status.textContent = 'Сеанс завершён. Войдите, чтобы изменить запись.';
      } else if (!response.ok) {
        status.textContent = 'Не удалось отменить запись. Попробуйте позже.';
      } else {
        session.registrations.set(listing.id, { event_id: listing.id, status: 'cancelled' });
        status.textContent = 'Запись отменена.';
      }
    } catch {
      status.textContent = 'Нет связи с сервером. Попробуйте ещё раз.';
    } finally {
      busy = false; updateControls();
    }
  });

  updateControls();
  actions.append(register, cancel);
  card.append(actions, status);
}

export async function loadPublicBoard({ root, document = globalThis.document, fetchImpl = globalThis.fetch, location = document?.defaultView?.location ?? globalThis.location, confirmImpl = globalThis.confirm?.bind(globalThis), personalDataTimeoutMs = 5000, listingTimeoutMs = 10000, board = { page: 0, search: '', category: 'Все', view: 'all' } }) {
  bindBoardLifecycle(root, document, { root, document, fetchImpl, location, confirmImpl, personalDataTimeoutMs, listingTimeoutMs, board });
  clearTimeout(boardSearchTimers.get(root));
  boardSearchTimers.delete(root);
  // Event cards may have been moved into the pulse by an earlier board load.
  for (const card of document.querySelectorAll?.('#ruPulse > [data-ru-board-event]') || []) card.remove();
  if (!root || !document || typeof fetchImpl !== 'function') throw new TypeError('public board dependencies are required');
  if (document.getElementById && !document.getElementById('ruOpenMessages')) {
    const open = element(document, 'button', 'ru-button', 'Личные сообщения');
    open.id = 'ruOpenMessages'; open.type = 'button'; open.setAttribute('aria-expanded', 'false');
    const panel = element(document, 'section', 'ru-messages', '');
    panel.id = 'ruMessages'; panel.hidden = true; panel.setAttribute('aria-label', 'Личные сообщения');
    const heading = element(document, 'h2', '', 'Личные сообщения');
    const status = element(document, 'p', 'ru-messages-status', 'Войдите, чтобы открыть переписку.');
    status.id = 'ruMessagesStatus'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const back = element(document, 'button', 'ru-button', 'К списку диалогов');
    back.id = 'ruMessagesBack'; back.type = 'button'; back.hidden = true;
    const list = element(document, 'div', 'ru-message-list', ''); list.id = 'ruMessageList';
    const form = document.createElement('form'); form.id = 'ruMessageForm'; form.className = 'ru-message-form'; form.hidden = true;
    const input = document.createElement('input'); input.name = 'body'; input.maxLength = 1000; input.required = true;
    input.autocomplete = 'off'; input.placeholder = 'Написать ответ'; input.setAttribute('aria-label', 'Текст ответа');
    const send = element(document, 'button', 'ru-message-send', 'Отправить'); send.type = 'submit';
    form.append(input, send); panel.append(heading, status, back, list, form);
    root.parentNode?.insertBefore(open, root);
    root.parentNode?.insertBefore(panel, root.nextSibling);
  }
  if (document.getElementById && !messagesInitialized) {
    messagesInitialized = true;
    void initializeMessages({ document, fetchImpl, location });
  }
  const generation = (boardLoads.get(root) ?? 0) + 1;
  boardLoads.set(root, generation);
  boardRequests.get(root)?.abort();
  const listingRequest = new AbortController();
  boardRequests.set(root, listingRequest);
  if (!root.firstChild) root.replaceChildren(element(document, 'p', 'ru-board-status', 'Загружаем объявления…'));
  const reload = changes => {
    const next = { ...board, ...changes };
    if (changes.page === 0 && !changes.history) { next.history = [null]; next.before = null; }
    if (typeof globalThis.CustomEvent === 'function')
      document.dispatchEvent?.(new CustomEvent('famru:board-state', { detail: next }));
    void loadPublicBoard({ root, document, fetchImpl, location, confirmImpl,
      personalDataTimeoutMs, listingTimeoutMs, board: next });
  };
  try {
    const params = new URLSearchParams();
    if (board.before) params.set('before', board.before);
    else if (board.page) params.set('page', String(board.page));
    if (board.search) params.set('q', board.search);
    if (board.category !== 'Все') params.set('category', board.category);
    if (board.view !== 'all') params.set('view', board.view);
    let listingTimer;
    let result;
    try {
      result = await Promise.race([
        (async () => {
          const response = await fetchImpl('/api/v1/listings' + (params.size ? '?' + params : ''), {
            method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: listingRequest.signal,
            headers: { accept: 'application/json' }
          });
          if (!response.ok) throw new Error('listing_read_unavailable');
          return response.json();
        })(),
        new Promise((_, reject) => {
          listingRequest.signal.addEventListener('abort', () => reject(new Error('listing_read_aborted')), { once: true });
          listingTimer = setTimeout(() => listingRequest.abort(), listingTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(listingTimer);
      if (boardRequests.get(root) === listingRequest) boardRequests.delete(root);
    }
    if (boardLoads.get(root) !== generation) return;
    if (!result?.ok || !Array.isArray(result.listings) || result.listings.length > MAX_PUBLIC_LISTINGS) throw new Error('invalid_listing_response');
    const events = result.listings.some(listing => listing?.is_event === true);
    if (result.listings.length === 0 && !board.search && board.category === 'Все' && board.view === 'all' && board.page === 0) {
      const controller = new AbortController();
      let timer;
      const favorites = await Promise.race([
        loadMyFavorites(fetchImpl, controller.signal, []),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), personalDataTimeoutMs); }),
      ]);
      clearTimeout(timer);
      if (favorites === null) controller.abort();
      if (boardLoads.get(root) !== generation) return;
      const status = element(document, 'p', 'ru-board-status', favorites?.state === 'guest'
        ? 'Войдите, чтобы смотреть объявления своей школы.'
        : !favorites || favorites.state === 'unavailable'
          ? 'Не удалось проверить доступ к доске. Попробуйте обновить страницу.'
        : 'Пока нет опубликованных объявлений. Новые объявления появятся после проверки администрацией школы.');
      if (favorites?.state === 'guest') {
        const login = element(document, 'a', 'ru-board-login', 'Войти через Яндекс ID');
        login.href = '/auth/yandex/start';
        root.replaceChildren(status, login);
        return;
      }
      if (typeof result.has_more !== 'boolean') { root.replaceChildren(status); return; }
    }
    const personalDataController = new AbortController();
    let personalDataTimer;
    const personalData = Promise.all([
      loadMyFavorites(fetchImpl, personalDataController.signal, result.listings.map(row => row?.id)),
      loadMyActiveListingIds(fetchImpl, personalDataController.signal, result.listings.map(row => row?.id)),
      events ? loadMyEventRegistrations(fetchImpl, personalDataController.signal) : Promise.resolve({ state: 'guest', registrations: new Map() }),
    ]);
    const timedOut = new Promise(resolve => {
      personalDataTimer = setTimeout(() => resolve(null), personalDataTimeoutMs);
    });
    const personalState = await Promise.race([personalData, timedOut]);
    clearTimeout(personalDataTimer);
    if (personalState === null) personalDataController.abort();
    if (boardLoads.get(root) !== generation) return;
    const [favorites, ownListingIds, session] = personalState ?? [
      { state: 'unavailable', ids: new Set() }, new Set(),
      { state: 'unavailable', registrations: new Map() },
    ];
    const cards = [];
    const details = createListingDetailsDialog({ document });
    let updateResults = () => {};
    for (const listing of result.listings) {
      if (!listing || typeof listing.id !== 'string' || typeof listing.title !== 'string'
          || typeof listing.description !== 'string' || typeof listing.category !== 'string') continue;
      const card = element(document, 'article', 'ru-listing-card');
      if (listing.is_event === true) card.setAttribute('data-ru-board-event', 'true');
      card.append(element(document, 'p', 'ru-listing-category', listing.category));
      const imageWrap = element(document, 'div', 'l-imgwrap');
      if (listing.photo_url === `/api/v1/listings/${listing.id}/photo`) {
        const photo = document.createElement('img');
        photo.className = 'ru-listing-photo';
        photo.src = listing.photo_url;
        photo.alt = `Фото: ${listing.title}`;
        photo.loading = 'lazy';
        photo.referrerPolicy = 'no-referrer';
        imageWrap.append(photo);
      } else {
        imageWrap.append(element(document, 'div', 'card-placeholder'));
      }
      imageWrap.append(element(document, 'span', 'l-badge', listing.category));
      card.append(imageWrap);
      const body = element(document, 'div', 'l-body');
      body.append(element(document, 'h2', 'ru-listing-title l-title', listing.title));
      body.append(element(document, 'p', 'ru-listing-description l-description', listing.description));
      body.append(element(document, 'p', 'ru-listing-price l-price', typeof listing.price_text === 'string' ? listing.price_text : ''));
      const detailsButton = element(document, 'button', 'l-details-btn', 'Подробнее');
      detailsButton.type = 'button';
      detailsButton.setAttribute('aria-label', `Подробнее об объявлении ${listing.title}`);
      detailsButton.addEventListener('click', event => details.open(listing, event.currentTarget || detailsButton));
      body.append(detailsButton);
      card.append(body);
      addOwnListingDeleteControl({ card, listing, document, fetchImpl, ownListingIds, confirmImpl });
      addFavoriteControl({ card, listing, document, fetchImpl, favorites, location, onChange: () => updateResults() });
      addListingContactForm({ card, listing, document, fetchImpl, favorites, location });
      if (listing.is_event === true) {
        card.append(element(document, 'p', 'ru-listing-event', 'Мероприятие'));
        addEventRegistrationControls({ card, listing, document, fetchImpl, session, location });
      }
      cards.push({ card, listing });
    }
    if (result.listings.length && cards.length === 0) throw new Error('invalid_listing_response');

    const toolbar = element(document, 'div', 'ru-board-controls');
    const search = document.createElement('input');
    search.type = 'search'; search.maxLength = 120; search.placeholder = 'Поиск по объявлениям'; search.value = board.search;
    search.setAttribute('aria-label', 'Поиск по объявлениям');
    const filters = element(document, 'div', 'ru-board-categories');
    filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', 'Категории объявлений');
    const views = element(document, 'div', 'ru-board-views');
    views.setAttribute('role', 'group'); views.setAttribute('aria-label', 'Раздел доски');
    const count = element(document, 'p', 'ru-board-count', ''); count.setAttribute('role', 'status'); count.setAttribute('aria-live', 'polite');
    if (root.getAttribute?.('data-ru-board-view') === 'favorites' && board.view !== 'favorites'
        && typeof result.has_more === 'boolean') { reload({ view: 'favorites', page: 0 }); return; }
    let category = board.category;
    let boardView = root.getAttribute?.('data-ru-board-view') === 'favorites' ? 'favorites' : board.view;
    const filterButtons = new Map();
    const viewButtons = new Map();
    updateResults = () => {
      const query = String(search.value || '').trim().toLocaleLowerCase('ru');
      let visible = 0;
      for (const { card, listing } of cards) {
        const categoryMatches = category === 'Все' || (category === 'Афиша' ? listing.is_event === true : listing.category === category);
        const viewMatches = boardView !== 'favorites' || favorites.ids.has(listing.id);
        const searchable = [listing.title, listing.description, listing.category, listing.price_text]
          .filter(value => typeof value === 'string').join(' ').toLocaleLowerCase('ru');
        const textMatches = !query || searchable.includes(query);
        card.hidden = !viewMatches || !categoryMatches || !textMatches;
        if (listing.is_event === true && boardView !== 'favorites') card.hidden = card.hidden || category !== 'Афиша';
        if (!card.hidden) visible++;
      }
      const pulseCards = [...(document.querySelectorAll?.('#ruPulse .ru-pulse-card') || [])];
      const afishaActive = category === 'Афиша' && boardView !== 'favorites';
      const pulseRoot = document.getElementById?.('ruPulse');
      pulseRoot?.setAttribute?.('data-afisha-active', String(afishaActive));
      const pulseChildren = Array.from(pulseRoot?.children || []);
      const pulseHeading = pulseChildren.find(child => child?.tagName === 'H2');
      if (pulseHeading) pulseHeading.textContent = afishaActive ? 'Афиша' : 'Новости и опросы школы';
      const eventCards = cards.filter(({ listing }) => listing.is_event === true);
      const eventDate = listing => {
        const raw = listing.event_date && listing.event_time ? `${listing.event_date}T${listing.event_time}` : listing.event_date;
        const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const pulseSortDate = card => Date.parse(card.getAttribute?.('data-sort-date') || '') || 0;
      const afishaOrder = [
        ...pulseCards.map(card => ({ card, at: pulseSortDate(card) })),
        ...eventCards.map(({ card, listing }) => ({ card, at: eventDate(listing) })),
      ].sort((left, right) => left.at - right.at);
      for (const card of pulseCards) {
        const searchable = String(card.getAttribute?.('data-search') || '').toLocaleLowerCase('ru');
        card.hidden = !afishaActive || Boolean(query && !searchable.includes(query));
        if (!card.hidden) visible++;
      }
      const pulseFeed = pulseChildren.find(child => child?.className === 'ru-pulse-feed');
      if (pulseRoot && pulseFeed && eventCards.length && boardView !== 'favorites') {
        const orderedCards = new Set(afishaOrder.map(item => item.card));
        const persistentChildren = pulseChildren.filter(child => !orderedCards.has(child));
        pulseRoot.replaceChildren(...persistentChildren, ...afishaOrder.map(item => item.card));
        for (const card of pulseCards) {
          card.hidden = !afishaActive || Boolean(query && !String(card.getAttribute?.('data-search') || '').toLocaleLowerCase('ru').includes(query));
        }
        for (const item of eventCards) {
          const searchable = [item.listing.title, item.listing.description, item.listing.category, item.listing.price_text]
            .filter(value => typeof value === 'string').join(' ').toLocaleLowerCase('ru');
          item.card.hidden = !afishaActive || Boolean(query && !searchable.includes(query));
        }
      }
      for (const [name, button] of filterButtons) button.setAttribute('aria-pressed', String(name === category));
      for (const [name, button] of viewButtons) button.setAttribute('aria-pressed', String(name === boardView));
      count.textContent = visible === 0
        ? boardView === 'favorites' && favorites.state !== 'authenticated'
          ? 'Войдите через Яндекс ID, чтобы открыть избранное.'
          : boardView === 'favorites' ? 'В избранном пока нет объявлений.' : 'Ничего не найдено. Измените запрос или категорию.'
        : formatVisibleCount(visible);
    };
    for (const [name, label] of [['all', 'Все объявления'], ['favorites', 'Избранное']]) {
      const button = element(document, 'button', 'ru-board-category', label);
      button.type = 'button'; button.setAttribute('data-view', name); button.setAttribute('aria-pressed', String(name === boardView));
      button.addEventListener('click', () => {
        const changed = boardView !== name;
        boardView = name; root.setAttribute?.('data-ru-board-view', name);
        if (changed) {
          category = 'Все'; search.value = '';
          for (const [label, filter] of filterButtons) filter.setAttribute('aria-pressed', String(label === category));
        }
        updateResults();
        if (changed && typeof result.has_more === 'boolean')
          reload({ view: name, page: 0, category: 'Все', search: '' });
      });
      viewButtons.set(name, button); views.append(button);
    }
    const categories = [...BOARD_CATEGORIES];
    for (const name of categories) {
      const button = element(document, 'button', 'ru-board-category', name);
      button.type = 'button';
      if (name === 'Афиша') button.id = 'ruBoardCategoryAfisha';
      button.setAttribute('aria-pressed', String(name === category));
      button.addEventListener('click', () => {
        category = name; updateResults();
        if (typeof result.has_more === 'boolean') reload({ category: name, page: 0, search: search.value.trim() });
      });
      filterButtons.set(name, button); filters.append(button);
    }
    search.addEventListener('input', () => {
      updateResults();
      clearTimeout(boardSearchTimers.get(root));
      // Discard any older response while the user is still editing.
      boardLoads.set(root, (boardLoads.get(root) ?? 0) + 1);
      boardSearchTimers.set(root, setTimeout(() => {
        reload({ search: search.value.trim(), category, view: boardView, page: 0 });
      }, 250));
    });
    const submit = element(document, 'button', 'ru-board-category', 'Найти по всей доске');
    submit.type = 'button';
    const submitSearch = () => reload({ search: search.value.trim(), category, view: boardView, page: 0 });
    submit.addEventListener('click', submitSearch);
    search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submitSearch(); } });
    const pages = element(document, 'div', 'ru-board-pages');
    const previous = element(document, 'button', 'ru-board-category', 'Назад');
    const next = element(document, 'button', 'ru-board-category', 'Далее');
    previous.type = next.type = 'button';
    previous.disabled = board.page === 0;
    next.disabled = result.has_more !== true || board.page >= 10000;
    previous.addEventListener('click', () => {
      const history = (board.history || [null]).slice(0, board.page);
      reload({ page: board.page - 1, history, before: history.at(-1) || null });
    });
    next.addEventListener('click', () => {
      const history = [...(board.history || [null]), result.next_cursor || null];
      reload({ page: board.page + 1, history, before: result.next_cursor || null });
    });
    pages.append(previous, element(document, 'span', '', `Страница ${board.page + 1}`), next);
    if (root._pulseUpdate) document.removeEventListener?.('famru:pulse-updated', root._pulseUpdate);
    root._pulseUpdate = updateResults;
    document.addEventListener?.('famru:pulse-updated', updateResults);
    toolbar.append(search, submit, views, filters, count, pages);
    const previousSearch = root.querySelector?.('.ru-board-controls input[type="search"]');
    const restoreFocus = previousSearch && document.activeElement === previousSearch;
    const selection = restoreFocus ? [previousSearch.selectionStart, previousSearch.selectionEnd] : null;
    root.replaceChildren(toolbar, ...cards.map(item => item.card), details.dialog);
    if (restoreFocus) {
      search.focus({ preventScroll: true });
      if (selection?.every(Number.isInteger)) search.setSelectionRange?.(...selection);
    }
    updateResults();
  } catch {
    if (boardLoads.get(root) !== generation) return;
    const error = element(document, 'p', 'ru-board-status', 'Не удалось загрузить объявления. Проверьте подключение и попробуйте ещё раз.');
    error.setAttribute('role', 'status');
    const retry = element(document, 'button', 'ru-board-retry', 'Повторить');
    retry.type = 'button';
    retry.addEventListener('click', () => reload({}));
    root.replaceChildren(error, retry);
  }
}

if (globalThis.document) {
  const root = globalThis.document.getElementById('publicListings');
  if (root) {
    // The discovery controls query the whole school board, including pages
    // that have not yet been loaded into the browser.
    document.addEventListener('famru:board-query', event => {
      const { search, category } = event.detail || {};
      if (typeof search !== 'string' || search.length > 120 || !BOARD_CATEGORIES.includes(category)) return;
      root.setAttribute('data-ru-board-view', 'all');
      void loadPublicBoard({ root, board: { page: 0, search, category, view: 'all' } });
    });
    void loadPublicBoard({ root });
  }
}
