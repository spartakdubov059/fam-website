import { mountArchivePhotos } from './archive-photo-loader.js';

const lifecycles = new WeakMap();

function node(document, tag, className, text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

async function readJson(response) { try { return await response.json(); } catch { return null; } }

export async function initializeProfileSettings({ document = globalThis.document, fetchImpl = globalThis.fetch, requestTimeoutMs = 8000 } = {}) {
  if (!document || typeof fetchImpl !== 'function' || document.getElementById('ruProfileSettings')) return;
  const request = async (url, init) => {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...init, signal: controller.signal });
          return { response, data: await readJson(response) };
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => {
          reject(Error('profile_request_timeout')); controller.abort();
        }, requestTimeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  const listingForm = document.getElementById('ruListingForm');
  const shell = listingForm?.parentElement;
  if (!shell) return;
  let lifecycle = lifecycles.get(listingForm);
  if (!lifecycle) {
    lifecycle = { generation: 0, suspended: false, section: null, dispose: () => {}, options: null };
    lifecycles.set(listingForm, lifecycle);
    const view = document.defaultView;
    view?.addEventListener?.('pagehide', () => {
      lifecycle.suspended = true;
      lifecycle.generation++;
      lifecycle.dispose();
      lifecycle.section?.remove();
      lifecycle.section = null;
    });
    view?.addEventListener?.('pageshow', () => {
      if (!lifecycle.suspended) return;
      lifecycle.suspended = false;
      void initializeProfileSettings(lifecycle.options);
    });
  }
  lifecycle.options = { document, fetchImpl, requestTimeoutMs };
  const generation = ++lifecycle.generation;
  const current = () => !lifecycle.suspended && generation === lifecycle.generation;
  if (!current()) return;


  const showUnavailable = message => {
    const section = node(document, 'section', 'ru-account-workflow');
    lifecycle.section = section;
    section.id = 'ruProfileSettings';
    section.setAttribute('aria-label', 'Настройки профиля');
    section.append(node(document, 'h2', '', 'Профиль временно недоступен'));
    const status = node(document, 'p', 'ru-note', message);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    section.append(status);
    const retry = node(document, 'button', 'ru-button', 'Повторить загрузку');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      if (!current()) return;
      section.remove(); lifecycle.section = null;
      void initializeProfileSettings(lifecycle.options);
    });
    section.append(retry);
    const anchor = listingForm.closest?.('dialog') || listingForm;
    if (typeof anchor.before === 'function') anchor.before(section);
    else shell.append(section);
  };

  let response;
  let data;
  try {
    ({ response, data } = await request('/api/v1/me', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } }));
  } catch {
    if (!current()) return;
    showUnavailable('Не удалось загрузить профиль. Данные аккаунта не считаются удалёнными. Проверьте соединение и попробуйте позже.');
    return;
  }
  if (!current()) return;
  if (!response.ok || !data?.ok || !data.profile?.id) {
    if (response.status !== 401) showUnavailable(response.status === 403
      ? 'Сервис не смог подтвердить профиль. Данные аккаунта не считаются удалёнными; попробуйте позже или обратитесь к администратору школы.'
      : 'Не удалось загрузить профиль. Данные аккаунта не считаются удалёнными. Проверьте соединение и попробуйте позже.');
    return;
  }

  const profile = data.profile;
  const section = node(document, 'section', 'ru-account-workflow');
  lifecycle.section = section;
  section.id = 'ruProfileSettings';
  section.setAttribute('aria-label', 'Настройки профиля');
  section.append(node(document, 'h2', '', 'Мой профиль'));
  section.append(node(document, 'p', 'ru-note', 'Укажите имя и сведения о себе. Изменения относятся только к вашему аккаунту.'));
  section.append(node(document, 'p', 'ru-note', 'Почта аккаунта управляется в Яндекс ID. Волна использует адрес из Яндекс ID для кодов подтверждения, но не сохраняет его в школьном профиле.'));
  const identitySettings = node(document, 'a', 'ru-auth-link', 'Управлять аккаунтом Яндекс ID');
  identitySettings.href = 'https://id.yandex.ru/';
  identitySettings.target = '_blank';
  identitySettings.rel = 'noopener noreferrer';
  section.append(identitySettings);
  const form = node(document, 'form', 'ru-listing-form');
  form.id = 'ruProfileSettingsForm';
  const field = (name, title, type = 'text') => {
    const label = node(document, 'label', '', title);
    const input = document.createElement(type === 'select' ? 'select' : 'input');
    input.name = name;
    if (type !== 'select') input.type = type;
    label.append(input);
    return { label, input };
  };
  const first = field('first_name', 'Имя'); first.input.maxLength = 60; first.input.required = true; first.input.value = profile.first_name || '';
  const last = field('last_name', 'Фамилия'); last.input.maxLength = 60; last.input.required = true; last.input.value = profile.last_name || '';
  const person = field('person_type', 'Кто вы', 'select'); person.input.required = true;
  for (const [value, title] of [['student', 'Ученик'], ['school_staff', 'Сотрудник школы'], ['parent', 'Родитель']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = title; person.input.append(option);
  }
  person.input.value = ['student', 'school_staff', 'parent'].includes(profile.person_type) ? profile.person_type : 'student';
  const schoolClass = field('class_name', 'Класс, например 8А'); schoolClass.input.maxLength = 8; schoolClass.input.autocomplete = 'off'; schoolClass.input.value = profile.class_name || '';
  const staffPosition = field('staff_position', 'Должность в школе'); staffPosition.input.maxLength = 100; staffPosition.input.value = profile.staff_position || '';
  const verification = node(document, 'p', 'ru-note', '');
  verification.setAttribute('role', 'status'); verification.setAttribute('aria-live', 'polite');
  const updateVerification = () => {
    const isStaff = person.input.value === 'school_staff';
    verification.hidden = !isStaff;
    if (!isStaff) return;
    verification.textContent = profile.staff_verification_status === 'approved'
      ? 'Должность подтверждена администратором школы.'
      : profile.staff_verification_status === 'rejected'
        ? 'Администратор не подтвердил должность. Исправьте её и сохраните профиль, чтобы отправить исправленную должность на проверку.'
        : 'Должность ожидает проверки администратором школы. До подтверждения статус сотрудника не подтверждён.';
  };
  const updateVisibility = () => {
    schoolClass.label.hidden = person.input.value !== 'student';
    schoolClass.input.required = person.input.value === 'student';
    staffPosition.label.hidden = person.input.value !== 'school_staff';
    staffPosition.input.required = person.input.value === 'school_staff';
    updateVerification();
  };
  person.input.addEventListener('change', updateVisibility);
  updateVisibility();
  const status = node(document, 'p', 'ru-note', '');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  if (!/^[a-f0-9]{64}$/.test(profile.profile_revision || ''))
    status.textContent = 'Не удалось подтвердить версию профиля. Откройте настройки заново.';
  const save = node(document, 'button', 'ru-button', 'Сохранить профиль'); save.type = 'submit';
  if (!/^[a-f0-9]{64}$/.test(profile.profile_revision || '')) save.disabled = true;
  form.append(first.label, last.label, person.label, schoolClass.label, staffPosition.label, verification, status, save);
  section.append(form);
  const anchor = listingForm.closest?.('dialog') || listingForm;
  if (typeof anchor.before === 'function') anchor.before(section); else shell.append(section);

  const archive = node(document, 'section', 'ru-archive');
  archive.setAttribute('aria-label', 'Архив фотографий мероприятий');
  archive.append(node(document, 'h3', '', 'Архив фотографий мероприятий'));
  archive.append(node(document, 'p', 'ru-note', 'Здесь доступны только ваши архивные фотографии. Ссылки обновляются при каждой загрузке и действуют недолго.'));
  const archiveStatus = node(document, 'p', 'ru-note', 'Нажмите «Загрузить архив», чтобы проверить наличие фотографий.');
  archiveStatus.setAttribute('role', 'status');
  archiveStatus.setAttribute('aria-live', 'polite');
  const archiveButton = node(document, 'button', 'ru-button', 'Загрузить архив');
  archiveButton.type = 'button';
  const gallery = node(document, 'div', 'ru-archive-grid');
  archive.append(archiveStatus, archiveButton, gallery);
  section.append(archive);

  let disposeArchivePhotos = () => {};
  lifecycle.dispose = () => disposeArchivePhotos();
  archiveButton.addEventListener('click', async () => {
    if (!current() || archiveButton.disabled) return;
    archiveButton.disabled = true;
    archiveStatus.textContent = 'Загружаем список фотографий…';
    disposeArchivePhotos();
    gallery.replaceChildren();
    try {
      const { response: listing, data: listed } = await request('/api/v1/me/archived-event-images', {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      });
      if (!current()) return;
      if (listing.status === 401) throw new Error('Войдите через Яндекс ID и повторите попытку.');
      if (!listing.ok || !listed?.ok || !Array.isArray(listed.images)
        || listed.images.some(item => !item || typeof item.id !== 'string'
          || !/^[a-f0-9]{20}-[a-f0-9]{64}\.(?:jpg|png|webp|gif|avif)$/i.test(item.id)
          || item.url !== `/api/v1/me/archived-event-images/${item.id}`)) {
        throw new Error('Не удалось получить список архива. Попробуйте позже.');
      }
      if (!listed.images.length) {
        archiveStatus.textContent = 'В архиве пока нет доступных фотографий.';
        return;
      }
      archiveStatus.textContent = `Фотографий в архиве: ${listed.images.length}. Они загрузятся при просмотре.`;
      disposeArchivePhotos = mountArchivePhotos({ items: listed.images, gallery, document, fetchImpl,
        onError() { if (current()) archiveStatus.textContent = 'Часть фотографий недоступна. Обновите архив, чтобы повторить.'; } });
    } catch (error) {
      if (!current()) return;
      archiveStatus.textContent = error instanceof Error && error.message === 'Войдите через Яндекс ID и повторите попытку.'
        ? error.message : 'Архив временно недоступен. Попробуйте позже.';
    } finally { archiveButton.disabled = false; }
  });

  let revision = profile.profile_revision;
  let conflictRevision = null;
  let invalidated = !/^[a-f0-9]{64}$/.test(revision || '');
  const conflict = node(document, 'section', 'ru-note');
  conflict.hidden = true;
  const latest = node(document, 'p', '');
  const overwrite = node(document, 'button', 'ru-button', 'Сохранить мой вариант поверх показанного');
  overwrite.type = 'button';
  conflict.append(latest, overwrite); form.append(conflict);
  function invalidateSession() {
    invalidated = true; conflictRevision = null; conflict.hidden = true;
    for (const input of [first.input, last.input, schoolClass.input, staffPosition.input]) input.value = '';
    status.textContent = 'Сеанс изменился. Откройте настройки профиля заново.';
  }
  async function saveProfile() {
    if (!current() || save.disabled || invalidated) return;
    save.disabled = true; status.textContent = 'Сохраняем изменения…';
    const personType = person.input.value;
    const payload = {
      first_name: first.input.value,
      last_name: last.input.value,
      person_type: personType,
      class_name: personType === 'student' ? schoolClass.input.value : '',
      staff_position: personType === 'school_staff' ? staffPosition.input.value : '',
      expected_revision: revision,
    };
    const draftChanged = () => first.input.value !== payload.first_name
      || last.input.value !== payload.last_name || person.input.value !== payload.person_type
      || (person.input.value === 'student' && schoolClass.input.value !== payload.class_name)
      || (person.input.value === 'school_staff' && staffPosition.input.value !== payload.staff_position);
    try {
      const { response: result, data: updated } = await request('/api/v1/me', {
        method: 'PATCH', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!current()) return;
      if (result.status === 409 && updated?.error === 'profile_changed') {
        conflict.hidden = true; conflictRevision = null;
        status.textContent = 'Профиль изменился в другом сеансе. Ваши правки остались в форме.';
        const { response, data: fresh } = await request('/api/v1/me', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
        if (!current()) return;
        if (response.status === 401 || (response.ok && fresh?.profile?.id && fresh.profile.id !== profile.id)) {
          invalidateSession(); return;
        }
        if (!response.ok || fresh?.profile?.id !== profile.id || !/^[a-f0-9]{64}$/.test(fresh?.profile?.profile_revision || '')) {
          status.textContent += ' Не удалось загрузить актуальную версию.';
          return;
        }
        const p = fresh.profile;
        conflictRevision = p.profile_revision;
        latest.textContent = 'Сейчас сохранено: ' + [p.first_name, p.last_name, p.person_type, p.class_name, p.staff_position].filter(Boolean).join(' · ');
        conflict.hidden = false;
      } else if (result.status === 401) invalidateSession();
      else if (result.status === 400 && updated?.error === 'invalid_profile_identity') status.textContent = 'Проверьте имя, фамилию, класс и должность.';
      else if (!result.ok || !updated?.ok) status.textContent = 'Не удалось сохранить профиль. Попробуйте позже.';
      else {
        revision = updated.profile?.profile_revision || revision;
        conflictRevision = null; conflict.hidden = true;
        if (updated.profile?.person_type) profile.person_type = updated.profile.person_type;
        if (updated.profile?.staff_position !== undefined) profile.staff_position = updated.profile.staff_position;
        if (updated.profile?.staff_verification_status) profile.staff_verification_status = updated.profile.staff_verification_status;
        updateVerification();
        status.textContent = draftChanged() ? 'Профиль сохранён. Новые правки остались в форме.' : 'Профиль сохранён.';
      }
    } catch {
      if (!current()) return;
      status.textContent = 'Нет связи с сервером. Изменения не подтверждены.';
      // The write may have succeeded before its response was lost. Read back
      // the same account before reporting success or allowing another write.
      try {
        const { response, data } = await request('/api/v1/me', { credentials: 'same-origin', cache: 'no-store' });
        if (!current()) return;
        if (response.status === 401 || response.status === 403
          || (response.ok && data?.profile?.id && data.profile.id !== profile.id)) {
          invalidateSession(); return;
        }
        const fresh = data?.profile;
        if (response.ok && fresh?.id === profile.id && /^[a-f0-9]{64}$/.test(fresh.profile_revision || '')
          && ['first_name', 'last_name', 'person_type', 'class_name', 'staff_position']
            .every(key => {
              const value = String(payload[key] ?? '');
              const normalized = key === 'class_name' ? value.trim().toUpperCase().replace(/\s+/gu, '') : value.trim();
              return String(fresh[key] ?? '') === normalized;
            })) {
          revision = fresh.profile_revision; conflictRevision = null; conflict.hidden = true;
          profile.staff_verification_status = fresh.staff_verification_status;
          updateVerification();
          status.textContent = draftChanged()
            ? 'Сохранённые изменения подтверждены сервером. Новые правки остались в форме.'
            : 'Сохранённые изменения подтверждены сервером.';
        }
      } catch { /* Keep the unconfirmed draft for a later retry. */ }
    }
    finally { save.disabled = invalidated; }
  }
  form.addEventListener('submit', async event => { event.preventDefault(); await saveProfile(); });
  overwrite.addEventListener('click', () => {
    if (!conflictRevision || save.disabled) return;
    revision = conflictRevision; conflictRevision = null; conflict.hidden = true;
    void saveProfile();
  });
}

if (globalThis.document) void initializeProfileSettings();
