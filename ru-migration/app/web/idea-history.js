const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function node(document, tag, className, text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
async function readJson(response) { try { return await response.json(); } catch { return null; } }

export async function initializeIdeaHistory({ document = globalThis.document, fetchImpl = globalThis.fetch,
  confirmImpl = message => typeof globalThis.confirm === 'function' && globalThis.confirm(message) } = {}) {
  const root = document?.getElementById?.('ruIdeaHistory');
  if (!root || typeof fetchImpl !== 'function') return;
  root.hidden = true;
  const heading = node(document, 'h2', '', 'Мои идеи');
  const status = node(document, 'p', 'ru-note', 'Загружаем историю идей…');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const list = node(document, 'div', 'ru-idea-history-list');
  const clearAll = node(document, 'button', 'ru-button', 'Удалить все мои идеи');
  clearAll.type = 'button'; clearAll.hidden = true;
  const refresh = node(document, 'button', 'ru-button', 'Обновить статус идей');
  refresh.type = 'button';
  const more = node(document, 'button', 'ru-button', 'Показать старые идеи');
  more.type = 'button'; more.hidden = true;
  root.replaceChildren(heading, status, clearAll, list, refresh, more);
  let generation = 0, owner = null, nextCursor = null, suspended = false;
  const cursorValid = value => typeof value === 'string'
    && /^(0|[1-9][0-9]{0,18})\.[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  const readPage = async before => {
    const url = '/api/v1/me/ideas' + (before ? '?before=' + encodeURIComponent(before) : '');
    const response = await fetchImpl(url, {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    });
    if (response.status === 401) return null;
    const result = await readJson(response);
    if (!response.ok || !result?.ok || !Array.isArray(result.ideas) || result.ideas.length > 50
        || (result.has_more === true && !cursorValid(result.next_cursor))) throw Error('ideas_unavailable');
    return result;
  };

  const load = async (append = false) => {
    if (suspended) return;
    const request = ++generation;
    const cursor = append ? nextCursor : null;
    status.textContent = 'Загружаем историю идей…';
    if (!append) { list.replaceChildren(); owner = null; nextCursor = null; }
    more.disabled = true;
    try {
      const result = await readPage(cursor);
      if (request !== generation) return;
      if (!result) { root.hidden = true; list.replaceChildren(); nextCursor = null; more.hidden = true; return; }
      root.hidden = false;
      if (append && (!owner || result.owner_id !== owner)) { await load(); return; }
      owner = result.owner_id || null;
      nextCursor = result.has_more === true ? result.next_cursor : null;
      more.hidden = !nextCursor;
      status.textContent = result.ideas.length ? '' : append ? 'Старых идей больше нет.' : 'Вы ещё не отправляли идеи.';
      clearAll.hidden = !append && result.ideas.length === 0;
      clearAll.onclick = async () => {
        if (clearAll.disabled) return;
        clearAll.disabled = true;
        const current = generation, ids = new Set(), cursors = new Set();
        let deleted = 0;
        try {
          // Collect every page before asking for confirmation. Never silently
          // delete just the visible page or continue through a changed session.
          let before = null, account = null, pages = 0;
          do {
            if (++pages > 201) throw Error('history_too_large');
            const page = await readPage(before);
            if (current !== generation || !UUID.test(page.owner_id || '')
                || (account && page.owner_id !== account)) throw Error('session_changed');
            account = page.owner_id;
            for (const idea of page.ideas) {
              if (!UUID.test(idea?.id || '') || ids.has(idea.id)) throw Error('invalid_history');
              ids.add(idea.id);
            }
            if (ids.size > 10000) throw Error('history_too_large');
            before = page.has_more ? page.next_cursor : null;
            if (before && cursors.has(before)) throw Error('repeated_cursor');
            if (before) cursors.add(before);
          } while (before);
          if (!ids.size || !confirmImpl(`Удалить все ваши идеи (${ids.size}) и связанные фотографии?`)) return;
          for (const id of ids) {
            if (current !== generation) throw Error('view_changed');
            const response = await fetchImpl(`/api/v1/ideas/${id}`, { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
            const deletion = await readJson(response);
            if (!response.ok || !deletion?.ok) throw Error('delete_failed');
            deleted++;
          }
          await load();
          status.textContent = `Удалены все ваши идеи: ${deleted}.`;
        } catch {
          await load();
          status.textContent = `Удалено идей: ${deleted}. Не удалось завершить операцию. Обновите историю перед повтором.`;
        } finally { clearAll.disabled = false; }
      };
      for (const idea of result.ideas) {
        if (!idea || !UUID.test(idea.id || '') || typeof idea.text !== 'string' || idea.text.length > 1000) continue;
        const card = node(document, 'article', 'ru-idea-history-card');
        card.append(node(document, 'p', 'ru-idea-history-text', idea.text));
        const reviewStatus = idea.admin_status === 'done' ? 'Выполнено'
          : idea.admin_status === 'in_progress' ? 'В работе'
            : idea.admin_status === 'rejected' ? 'Отклонено'
              : idea.ai_status === 'pending' ? 'Ожидает проверки безопасности'
                : 'Отправлено школьной команде';
        card.append(node(document, 'p', 'ru-idea-history-status', reviewStatus));
        const count = Number.isSafeInteger(idea.image_count) ? Math.max(0, Math.min(3, idea.image_count)) : 0;
        if (count && ['pending', 'approved'].includes(idea.image_status)) {
          const photos = node(document, 'div', 'ru-idea-history-photos');
          for (let index = 0; index < count; index++) {
            const image = document.createElement('img');
            image.src = `/api/v1/ideas/${idea.id}/images/${index}`;
            image.alt = `Фото ${index + 1} к вашей идее`;
            image.loading = 'lazy'; image.referrerPolicy = 'no-referrer';
            photos.append(image);
          }
          card.append(photos);
        }
        if (typeof idea.created_at === 'string') {
          const date = new Date(idea.created_at);
          if (Number.isFinite(date.getTime())) card.append(node(document, 'time', 'ru-idea-history-date', date.toLocaleString('ru-RU')));
        }
        const remove = node(document, 'button', 'ru-button', 'Удалить мою идею');
        remove.type = 'button';
        remove.addEventListener('click', async () => {
          if (!confirmImpl('Удалить эту идею и связанные с ней фотографии?')) return;
          remove.disabled = true; status.textContent = 'Удаляем идею…';
          try {
            const deletion = await fetchImpl(`/api/v1/ideas/${idea.id}`, { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
            const result = await readJson(deletion);
            if (!deletion.ok || !result?.ok) throw new Error('delete_failed');
            await load();
            if (result.image_cleanup === 'queued') status.textContent = 'Идея удалена; связанные фотографии поставлены в очередь очистки.';
          } catch { status.textContent = 'Не удалось удалить идею. Обновите историю и повторите попытку.'; remove.disabled = false; }
        });
        card.append(remove);
        list.append(card);
      }
    } catch {
      if (request !== generation) return;
      root.hidden = false;
      status.textContent = 'Нет связи с сервером. История идей не загружена.';
    } finally { if (request === generation) more.disabled = false; }
  };
  more.addEventListener('click', () => { if (nextCursor && !more.disabled) void load(true); });
  refresh.addEventListener('click', () => { void load(); });
  document.addEventListener?.('ru:idea-submitted', () => { void load(); });
  document.addEventListener?.('famru:view-changed', () => {
    if (document.getElementById('mainContent')?.getAttribute('data-ru-active-view') === 'profile') void load();
  });
  document.defaultView?.addEventListener?.('pagehide', () => {
    suspended = true; generation++; owner = null; nextCursor = null;
    root.hidden = true; list.replaceChildren(); clearAll.hidden = true; more.hidden = true;
  });
  document.defaultView?.addEventListener?.('pageshow', () => {
    if (!suspended) return;
    suspended = false; void load();
  });
  const retry = node(document, 'button', 'ru-button', 'Повторить');
  retry.type = 'button'; retry.addEventListener('click', () => { void load(); });
  await load();
  if (root.hidden === false && /временно недоступна|не загружена/.test(status.textContent)) root.append(retry);
}

if (globalThis.document) void initializeIdeaHistory();
