import { prepareGatewayImage } from './gateway-image.js';
const STAFF_ROLES = new Set(['school_admin', 'council_member']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IMAGE_KEY = /^pending\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/i;
const AVATAR_URL = /^\/api\/v1\/avatars\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/photo$/i;
const lifecycles = new WeakMap();

function node(document, tag, className, text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

async function json(response) {
  try { return await response.json(); } catch { return null; }
}

export async function initializeAvatarWorkflow({ document = globalThis.document, fetchImpl = globalThis.fetch,
  prepareUploadImage = prepareGatewayImage, requestTimeoutMs = 8000 } = {}) {
  if (!document || typeof fetchImpl !== 'function') return;
  const boundedRequest = async (url, init) => {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...init, signal: controller.signal });
          return { response, result: await json(response) };
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => {
          reject(Error('avatar_request_timeout')); controller.abort();
        }, requestTimeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  const section = document.getElementById('ruAvatarWorkflow');
  const reviewRoot = document.getElementById('ruAvatarReviewQueue');
  const moderationPanel = document.getElementById('ruModeration');
  if (!section) return;
  let state = lifecycles.get(section);
  const clear = () => {
    section.hidden = true;
    section.replaceChildren();
    reviewRoot?.replaceChildren();
  };
  if (!state) {
    state = { generation: 0, suspended: false, options: null };
    lifecycles.set(section, state);
    document.defaultView?.addEventListener?.('pagehide', () => {
      state.suspended = true;
      state.generation++;
      clear();
    });
    document.defaultView?.addEventListener?.('pageshow', () => {
      if (!state.suspended) return;
      state.suspended = false;
      void initializeAvatarWorkflow(state.options);
    });
  }
  state.options = { document, fetchImpl, prepareUploadImage, requestTimeoutMs };
  const generation = ++state.generation;
  clear();
  if (state.suspended) return;
  const current = () => !state.suspended && generation === state.generation;

  let me;
  try {
    const response = await fetchImpl('/api/v1/me', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
    if (!response.ok) return;
    me = await json(response);
  } catch { return; }
  if (!current() || !me?.ok || !me.profile?.id) return;

  section.hidden = false;
  section.append(node(document, 'h2', '', 'Фото профиля'));
  const status = node(document, 'p', 'ru-note', 'Новая фотография останется закрытой до проверки школьным модератором.');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  section.append(status);
  if (typeof me.profile.avatar_url === 'string' && AVATAR_URL.test(me.profile.avatar_url)) {
    const current = document.createElement('img');
    current.src = me.profile.avatar_url; current.alt = 'Текущее фото профиля';
    current.width = 80; current.height = 80; current.loading = 'lazy';
    section.append(current);
  }

  const form = document.createElement('form'); form.className = 'ru-avatar-form';
  const label = node(document, 'label', '', 'Выберите JPEG, PNG или WebP (до 2 МБ)');
  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.name = 'avatar'; fileInput.accept = 'image/jpeg,image/png,image/webp';
  label.append(fileInput);
  const submit = node(document, 'button', 'ru-button', 'Отправить на проверку'); submit.type = 'submit';
  form.append(label, submit); section.append(form);

  const retry = node(document, 'button', 'ru-button', 'Повторить отправку фото');
  retry.type = 'button'; retry.hidden = true; form.append(retry);
  let attempt = null;
  async function sendAvatar(retryOriginal = false) {
    if (!current() || submit.disabled || (retryOriginal && !attempt)) return;
    const file = retryOriginal ? attempt.file : fileInput.files?.[0];
    if (attempt && !retryOriginal && attempt.file !== file) {
      status.textContent = 'Предыдущая отправка не подтверждена. Повторите её кнопкой ниже.';
      retry.hidden = false; return;
    }
    if (!file || !IMAGE_TYPES.has(file.type) || file.size < 1 || file.size > MAX_IMAGE_BYTES) {
      status.textContent = 'Выберите JPEG, PNG или WebP размером не более 2 МБ.';
      return;
    }
    if (!attempt) {
      if (typeof globalThis.crypto?.getRandomValues !== 'function') {
        status.textContent = 'Безопасная отправка недоступна в этом браузере.'; return;
      }
      const uploadId = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      attempt = { file, uploadId, key: null, prepared: null, uncertain: false };
    }
    const active = attempt;
    submit.disabled = true; retry.disabled = true;
    let sent = false, definite = false, uploading = false, uploadRejected = false;
    try {
      if (!active.key) {
        status.textContent = 'Загружаем фото в российское хранилище…';
        active.prepared ||= await prepareUploadImage(file, { document });
        const uploadFile = active.prepared;
        uploading = true;
        const { response: uploadResponse, result: upload } = await boundedRequest('/api/v1/avatars/media/pending', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': uploadFile.type || file.type, accept: 'application/json', 'x-upload-id': active.uploadId }, body: uploadFile,
        });
        uploadRejected = uploadResponse.status >= 400 && uploadResponse.status < 500 && !active.uncertain;
        if (!uploadResponse.ok || typeof upload?.image?.key !== 'string' || !IMAGE_KEY.test(upload.image.key)) throw new Error('upload_failed');
        active.key = upload.image.key;
        active.uncertain = false; // No review submission has happened yet.
        uploading = false;
      }
      if (!current()) return;
      sent = true;
      const { response, result } = await boundedRequest('/api/v1/me/avatar', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ image_key: active.key }),
      });
      if (!current()) return;
      if (!response.ok || !result?.ok || !['pending', 'approved', 'rejected'].includes(result.status)) {
        definite = response.status >= 400 && response.status < 500 && !active.uncertain;
        throw new Error('review_unavailable');
      }
      attempt = null; retry.hidden = true;
      if (fileInput.files?.[0] === file) form.reset();
      status.textContent = result.status === 'approved' ? 'Фото уже одобрено модераторами.'
        : result.status === 'rejected' ? 'Фото отклонено модераторами. Можно выбрать другое.'
          : 'Фото отправлено модераторам вашей школы. Старое фото останется до решения.';
    } catch {
      if (!current()) return;
      if ((uploading && !uploadRejected) || (sent && !definite)) {
        active.uncertain = true; retry.hidden = false;
        status.textContent = 'Нет подтверждения. Повторите отправку того же закрытого фото.';
        return;
      }
      attempt = null; retry.hidden = true;
      if (active.key) {
        const objectId = active.key.split('/').at(-1)?.replace(/\.webp$/i, '');
        if (UUID.test(objectId || '')) {
          try { await boundedRequest(`/api/v1/media/pending/${objectId}`, { method: 'DELETE', credentials: 'same-origin', cache: 'no-store' }); } catch { /* cleanup can retry later */ }
        }
      }
      status.textContent = 'Не удалось отправить фото. Проверьте подключение и попробуйте позже.';
    } finally { submit.disabled = false; retry.disabled = false; }
  }
  form.addEventListener('submit', async event => { event.preventDefault(); await sendAvatar(); });
  retry.addEventListener('click', () => { void sendAvatar(true); });

  if (!reviewRoot || !STAFF_ROLES.has(me.profile.role)) return;
  moderationPanel.hidden = false;
  const reviewPanel = node(document, 'section', 'ru-moderation-card');
  reviewPanel.append(node(document, 'h3', '', 'Фото профиля на проверке'));
  const reviewStatus = node(document, 'p', 'ru-note', '');
  reviewStatus.setAttribute('role', 'status'); reviewStatus.setAttribute('aria-live', 'polite');
  const list = node(document, 'div', 'ru-avatar-review-list', '');
  reviewPanel.append(reviewStatus, list); reviewRoot.replaceChildren(reviewPanel);

  async function loadReviews() {
    if (!current()) return;
    reviewStatus.textContent = 'Загружаем очередь…'; list.replaceChildren();
    try {
      const response = await fetchImpl('/api/v1/avatars/moderation', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      const result = await json(response);
      if (!current()) return;
      if (!response.ok || !result?.ok || !Array.isArray(result.requests)) throw new Error('queue_unavailable');
      reviewStatus.textContent = result.requests.length ? '' : 'Фото профиля на проверке нет.';
      const renderReview = item => {
        if (!item || !UUID.test(item.id || '') || item.photo_url !== `/api/v1/avatars/${item.id}/photo` || !AVATAR_URL.test(item.photo_url)) return;
        const card = node(document, 'article', 'ru-moderation-card');
        const photo = document.createElement('img');
        photo.src = item.photo_url; photo.alt = 'Фото профиля на проверке'; photo.width = 80; photo.height = 80; photo.loading = 'lazy';
        card.append(photo);
        if (typeof item.created_at === 'string') card.append(node(document, 'p', '', `Отправлено: ${new Date(item.created_at).toLocaleString('ru-RU')}`));
        const actions = node(document, 'div', 'ru-moderation-actions');
        for (const [decision, labelText] of [['approve', 'Одобрить'], ['reject', 'Отклонить']]) {
          const button = node(document, 'button', 'ru-button', labelText); button.type = 'button';
          button.addEventListener('click', async () => {
            if (!current() || button.disabled) return;
            button.disabled = true;
            try {
              const decisionResponse = await fetchImpl(`/api/v1/avatars/${item.id}/moderation`, {
                method: 'PATCH', credentials: 'same-origin', cache: 'no-store',
                headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ decision }),
              });
              const decided = await json(decisionResponse);
              if (!decisionResponse.ok || !decided?.ok) throw new Error('decision_unavailable');
              await loadReviews();
            } catch {
              reviewStatus.textContent = 'Не удалось сохранить решение. Обновите очередь и попробуйте ещё раз.';
              button.disabled = false;
            }
          });
          actions.append(button);
        }
        card.append(actions); list.append(card);
      };
      for (const item of result.requests) renderReview(item);
      if (result.has_more === true) {
        const more = node(document, 'button', 'ru-button', 'Ещё фотографии'); more.type = 'button';
        const valid = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})\./.test(value)
          && UUID.test(value.slice(value.indexOf('.') + 1));
        let cursor = result.next_cursor;
        const seen = new Set([cursor]);
        if (!valid(cursor)) { reviewStatus.textContent = 'Очередь загружена не полностью. Обновите список.'; return; }
        more.addEventListener('click', async () => {
          if (!current() || more.disabled || !valid(cursor)) return;
          more.disabled = true;
          try {
            const response = await fetchImpl('/api/v1/avatars/moderation?before=' + encodeURIComponent(cursor),
              { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
            const page = await json(response);
            if (!current()) return;
            if (!response.ok || !page?.ok || !Array.isArray(page.requests) || typeof page.has_more !== 'boolean'
                || (page.has_more && (!valid(page.next_cursor) || seen.has(page.next_cursor)))) throw Error('invalid_page');
            for (const item of page.requests) renderReview(item);
            cursor = page.has_more ? page.next_cursor : null;
            if (cursor) seen.add(cursor);
            more.hidden = !cursor;
            reviewStatus.textContent = cursor ? '' : 'Все фотографии загружены.';
          } catch { if (current()) reviewStatus.textContent = 'Не удалось загрузить следующие фотографии.'; }
          finally { more.disabled = false; }
        });
        list.append(more);
      }
    } catch { reviewStatus.textContent = 'Не удалось загрузить очередь фотографий.'; }
  }
  const refresh = node(document, 'button', 'ru-button', 'Обновить очередь'); refresh.type = 'button';
  refresh.addEventListener('click', loadReviews); reviewPanel.append(refresh);
  await loadReviews();
}

if (globalThis.document) void initializeAvatarWorkflow();
