const STATUSES = Object.freeze({ active: 'Опубликовано', pending: 'На проверке', rejected: 'Отклонено', archived: 'Снято с публикации' });
const PHOTOS = Object.freeze({ none: 'Без фото', pending: 'Фото ожидает проверки', approved: 'Фото проверено', rejected: 'Фото отклонено' });
const lifecycles = new WeakMap();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function element(document, tag, className, text = '') {
  const result = document.createElement(tag);
  if (className) result.className = className;
  result.textContent = text;
  return result;
}

async function readJson(response) { try { return await response.json(); } catch { return null; } }

export async function initializeOwnListings({ document = globalThis.document, fetchImpl = globalThis.fetch,
  confirmImpl = message => typeof globalThis.confirm === 'function' && globalThis.confirm(message) } = {}) {
  const section = document?.getElementById?.('ruOwnListings');
  if (!section || typeof fetchImpl !== 'function') return;
  let lifecycle = lifecycles.get(section);
  if (!lifecycle) {
    lifecycle = { generation: 0, suspended: false, options: null };
    lifecycles.set(section, lifecycle);
    const view = document?.defaultView;
    view?.addEventListener?.('pagehide', () => {
      lifecycle.suspended = true;
      lifecycle.generation++;
      section.hidden = true;
      section.replaceChildren();
    });
    view?.addEventListener?.('pageshow', () => {
      if (!lifecycle.suspended) return;
      lifecycle.suspended = false;
      void initializeOwnListings(lifecycle.options);
    });
    document.addEventListener?.('ru:listing-submitted', () => { void initializeOwnListings(lifecycle.options); });
    document.addEventListener?.('famru:view-changed', () => {
      if (document.getElementById('mainContent')?.getAttribute('data-ru-active-view') === 'profile')
        void initializeOwnListings(lifecycle.options);
    });
  }
  lifecycle.options = { document, fetchImpl, confirmImpl };
  const generation = ++lifecycle.generation;
  const current = () => !lifecycle.suspended && generation === lifecycle.generation;
  if (!current()) return;

  const status = element(document, 'p', 'ru-note', 'Загружаем ваши объявления…');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  section.replaceChildren(element(document, 'h2', '', 'Мои объявления'), status);
  let response; let result;
  try {
    response = await fetchImpl('/api/v1/me/listings?summary=1', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
    result = await readJson(response);
  } catch {
    if (!current()) return;
    status.textContent = 'Не удалось загрузить объявления. Проверьте соединение и попробуйте позже.';
    section.hidden = false;
    return;
  }
  if (!current()) return;
  if (response.status === 401) { section.hidden = true; return; }
  if (!response.ok || !result?.ok || !Array.isArray(result.listings)) {
    status.textContent = 'Список объявлений временно недоступен.';
    section.hidden = false;
    return;
  }
  const listings = result.listings.slice(0, 100).filter(item => item && typeof item.id === 'string'
    && typeof item.title === 'string' && Object.hasOwn(STATUSES, item.status));
  if (!listings.length) {
    status.textContent = 'У вас пока нет объявлений.';
    section.hidden = false;
    return;
  }
  status.remove();
  const cards = document.createElement('div'); cards.className = 'ru-own-listings-grid';
  const ownerId = result.owner_id;
  const render = items => {
    for (const listing of items) {
      const card = element(document, 'article', 'ru-own-listing');
      card.append(element(document, 'h3', '', listing.title.slice(0, 80)));
      card.append(element(document, 'p', 'ru-note', `Статус: ${STATUSES[listing.status]}`));
      if (typeof listing.description === 'string' && listing.description) card.append(element(document, 'p', '', listing.description.slice(0, 1000)));
      const meta = [typeof listing.category === 'string' ? listing.category.slice(0, 40) : '',
        typeof listing.price_text === 'string' ? listing.price_text.slice(0, 50) : '',
        Object.hasOwn(PHOTOS, listing.photo_status) ? PHOTOS[listing.photo_status] : ''].filter(Boolean).join(' · ');
      if (meta) card.append(element(document, 'p', 'ru-note', meta));
      if (UUID.test(listing.id)) {
        const actions = element(document, 'div', 'ru-own-listing-actions');
        const remove = element(document, 'button', 'ru-own-listing-delete', 'Удалить своё объявление');
        remove.type = 'button';
        const deleteStatus = element(document, 'p', 'ru-own-listing-status', '');
        deleteStatus.setAttribute('role', 'status'); deleteStatus.setAttribute('aria-live', 'polite');
        const check = element(document, 'button', 'ru-own-listing-delete', 'Проверить состояние');
        check.type = 'button'; check.hidden = true;
        let busy = false, uncertain = false;
        async function verifyDeletion() {
          uncertain = true; remove.disabled = true; check.hidden = false; check.disabled = true;
          deleteStatus.textContent = 'Проверяем состояние объявления…';
          try {
            const response = await fetchImpl('/api/v1/me/listings/' + listing.id, {
              method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
            });
            const result = await readJson(response);
            if (!current()) return;
            if (response.status === 401 || response.status === 403 || (result?.ok && result.owner_id !== ownerId)) {
              deleteStatus.textContent = 'Сеанс изменился. Обновите страницу.';
              check.hidden = true; return;
            }
            if (!response.ok || !result?.ok || typeof result.exists !== 'boolean' || !ownerId || result.owner_id !== ownerId)
              throw new Error('lookup unavailable');
            if (!result.exists) {
              remove.textContent = 'Отсутствует в списке'; check.hidden = true;
              deleteStatus.textContent = 'Объявления больше нет в вашем списке. Очистка фото не подтверждена.';
            } else {
              uncertain = false; remove.disabled = false; check.hidden = true;
              deleteStatus.textContent = 'Объявление ещё в вашем списке. Можно повторить удаление.';
            }
          } catch {
            if (current()) deleteStatus.textContent = 'Результат удаления неизвестен. Проверьте состояние ещё раз.';
          } finally { check.disabled = false; }
        }
        check.addEventListener('click', async () => {
          if (busy || !current()) return;
          busy = true;
          try { await verifyDeletion(); } finally { busy = false; }
        });
        remove.addEventListener('click', async () => {
          if (busy || uncertain || !current()) return;
          if (typeof confirmImpl !== 'function' || !confirmImpl(`Удалить объявление «${listing.title.slice(0, 80)}»? Его нельзя будет восстановить.`)) return;
          busy = true; remove.disabled = true; deleteStatus.textContent = 'Удаляем объявление…';
          try {
            const response = await fetchImpl(`/api/v1/listings/${listing.id}`, {
              method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
            });
            const result = await readJson(response);
            if (!current()) return;
            if (response.status === 401 || response.status === 403) {
              deleteStatus.textContent = 'Сеанс завершён или удаление недоступно. Обновите страницу.';
            } else if (!response.ok || result?.deleted !== true) await verifyDeletion();
            else {
              remove.textContent = 'Удалено';
              deleteStatus.textContent = result.image_cleanup === 'queued'
                ? 'Объявление удалено; фото будет очищено позже.' : 'Объявление удалено.';
            }
          } catch { if (current()) await verifyDeletion(); }
          finally {
            busy = false;
            if (!uncertain && remove.textContent !== 'Удалено') remove.disabled = false;
          }
        });
        actions.append(remove, deleteStatus, check); card.append(actions);
        if (listing.is_event === true && listing.status === 'active' && typeof ownerId === 'string') {
          const show = element(document, 'button', 'ru-own-listing-delete', 'Участники мероприятия');
          const people = element(document, 'div', 'ru-event-applicants');
          const notice = element(document, 'p', 'ru-note', '');
          const next = element(document, 'button', 'ru-own-listing-more', 'Ещё участники');
          show.type = next.type = 'button'; people.hidden = next.hidden = true;
          notice.setAttribute('role', 'status');
          let cursor = null, loading = false, started = false, count = 0;
          const seen = new Set();
          async function loadApplicants() {
            if (loading || !current()) return;
            loading = true; show.disabled = next.disabled = true;
            notice.textContent = 'Загружаем участников…';
            try {
              const response = await fetchImpl('/api/v1/listings/' + listing.id + '/registrations'
                + (cursor ? '?before=' + encodeURIComponent(cursor) : ''), {
                credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
              });
              const page = await readJson(response);
              if (!current()) return;
              if (response.status === 401 || response.status === 403 || (page?.ok && page.viewer_id !== ownerId)) {
                people.replaceChildren(); next.hidden = true; show.hidden = true;
                notice.textContent = 'Сеанс изменился. Обновите страницу.'; return;
              }
              if (!response.ok || !page?.ok || !Array.isArray(page.applicants) || page.applicants.length > 100
                  || page.applicants.some(person => !person || !UUID.test(person.user_id || '') || seen.has(person.user_id))
                  || new Set(page.applicants.map(person => person.user_id)).size !== page.applicants.length
                  || (page.has_more && (!UUID.test(page.next_cursor || '') || page.next_cursor === cursor
                    || page.applicants.at(-1)?.user_id !== page.next_cursor)))
                throw new Error('applicants unavailable');
              for (const person of page.applicants) {
                seen.add(person.user_id); count++;
                const name = [person.first_name, person.last_name, person.class_name]
                  .filter(value => typeof value === 'string').map(value => value.slice(0, 100)).join(' ');
                const state = { pending: 'На проверке', confirmed: 'Участие подтверждено',
                  rejected: 'Отклонено', cancelled: 'Отменено' }[person.status] || 'Статус неизвестен';
                people.append(element(document, 'p', '', (name || 'Участник') + ' · ' + state));
              }
              cursor = page.next_cursor; started = true; next.hidden = people.hidden || !page.has_more;
              notice.textContent = count ? '' : 'Заявок пока нет.';
            } catch {
              if (current()) notice.textContent = 'Не удалось загрузить участников. Попробуйте ещё раз.';
            } finally { loading = false; show.disabled = next.disabled = false; }
          }
          show.addEventListener('click', async () => {
            if (!current()) return;
            people.hidden = !people.hidden;
            show.textContent = people.hidden ? 'Участники мероприятия' : 'Скрыть участников';
            next.hidden = people.hidden || !cursor;
            if (!people.hidden && !started) await loadApplicants();
          });
          next.addEventListener('click', loadApplicants);
          people.append(notice);
          card.append(show, people, next);
        }
      }
      cards.append(card);
    }
  };
  render(listings);
  const more = element(document, 'button', 'ru-own-listing-more', 'Показать ещё');
  more.type = 'button';
  let cursor = result.next_cursor;
  const validCursor = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})\.[0-9a-f-]{36}$/i.test(value);
  more.hidden = !(result.has_more && validCursor(cursor) && typeof result.owner_id === 'string');
  let loading = false;
  more.addEventListener('click', async () => {
    if (!current() || loading || !validCursor(cursor)) return;
    loading = true; more.disabled = true;
    status.textContent = 'Загружаем следующие объявления…';
    try {
      const response = await fetchImpl('/api/v1/me/listings?summary=1&before=' + encodeURIComponent(cursor),
        { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      const page = await readJson(response);
      if (!current()) return;
      if (response.status === 401 || response.status === 403 || (page?.ok && page.owner_id !== result.owner_id)) {
        cards.replaceChildren(); more.hidden = true;
        status.textContent = 'Аккаунт изменился. Обновите страницу.';
        return;
      }
      if (!response.ok || !page?.ok || !Array.isArray(page.listings)) throw new Error('page unavailable');
      const items = page.listings.slice(0, 100).filter(item => item && typeof item.id === 'string'
        && typeof item.title === 'string' && Object.hasOwn(STATUSES, item.status));
      render(items);
      cursor = page.next_cursor;
      more.hidden = !(page.has_more && validCursor(cursor));
      status.textContent = more.hidden ? 'Все объявления загружены.' : '';
    } catch { if (!current()) return; status.textContent = 'Не удалось загрузить следующие объявления. Попробуйте ещё раз.'; }
    finally { loading = false; more.disabled = false; }
  });
  section.append(cards, more);
  if (!more.hidden) section.append(status);
  section.hidden = false;
}

if (globalThis.document) initializeOwnListings();
