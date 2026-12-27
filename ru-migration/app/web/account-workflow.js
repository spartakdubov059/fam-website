import './profile-settings.js';
import { requestWithEmailStepUp, stepUpFailureMessage } from './step-up-email.js';
import { announceSessionEnd } from './session-change.js';

const CONFIRMATION = 'УДАЛИТЬ МОЙ АККАУНТ';
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function node(document, tag, className, text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

async function json(response) {
  try { return await response.json(); } catch { return null; }
}

export async function initializeAccountWorkflow({ document = globalThis.document, fetchImpl = globalThis.fetch,
  location = globalThis.location } = {}) {
  if (!document || typeof fetchImpl !== 'function') return;
  const section = document.getElementById('ruAccountWorkflow');
  if (!section) return;

  let profile;
  try {
    const response = await fetchImpl('/api/v1/me', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
    const result = await json(response);
    if (!response.ok || !result?.ok || !USER_ID.test(result.profile?.id || '')) return;
    profile = result.profile;
  } catch { return; }

  section.hidden = false;
  section.append(node(document, 'h2', '', 'Удаление аккаунта'));
  section.append(node(document, 'p', 'ru-note', 'Удалятся профиль, ваши объявления, идеи, избранное, сообщения, записи на события и принадлежащие аккаунту фотографии. Действие необратимо. Последнего администратора школы удалить нельзя.'));
  const status = node(document, 'p', 'ru-note', 'Для удаления потребуется подтвердить доступ к почте Яндекс ID одноразовым кодом и ввести точную фразу подтверждения. Код не заменяет парольную аутентификацию Яндекс ID.');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  section.append(status);
  try {
    const response = await fetchImpl('/api/v1/me/suspension', {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    });
    const result = await json(response);
    if (response.ok && result?.ok && result.suspended && result.suspension) {
      const expiry = typeof result.suspension.expires_at === 'string' ? Date.parse(result.suspension.expires_at) : NaN;
      const date = Number.isFinite(expiry) ? new Date(expiry).toLocaleString('ru-RU') : 'неизвестное время';
      const reason = typeof result.suspension.reason === 'string' ? result.suspension.reason.slice(0, 240) : '';
      const notice = node(document, 'p', 'ru-note', `Для аккаунта действует временное ограничение до ${date}.${reason ? ` Причина: ${reason}` : ''} Статус доступен для просмотра. Для удаления потребуется одноразовый код на почту Яндекс ID.`);
      notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
      section.insertBefore ? section.insertBefore(notice, status) : section.append(notice);
    }
  } catch { /* Status lookup is informative; deletion authorization remains server-side. */ }
  const button = node(document, 'button', 'ru-button ru-account-delete-button', 'Удалить мой аккаунт');
  button.type = 'button'; section.append(button);
  let accountChanged = false;

  button.addEventListener('click', async () => {
    if (accountChanged || button.disabled) return;
    const confirmAction = document.defaultView?.confirm || globalThis.confirm;
    const promptAction = document.defaultView?.prompt || globalThis.prompt;
    if (typeof confirmAction !== 'function' || typeof promptAction !== 'function') {
      status.textContent = 'Браузер не поддерживает подтверждение удаления. Аккаунт не изменён.';
      return;
    }
    if (!confirmAction('Удалить аккаунт Волны и перечисленные выше данные без возможности восстановления?')) return;
    if (promptAction('Для продолжения введите точно: УДАЛИТЬ МОЙ АККАУНТ') !== CONFIRMATION) {
      status.textContent = 'Фраза не совпала. Аккаунт не изменён.';
      return;
    }
    button.disabled = true;
    status.textContent = 'Проверяем возможность безопасного удаления данных аккаунта…';
    try {
      const { response, result, stepUpError, retryAfterSeconds } = await requestWithEmailStepUp({ fetchImpl, promptImpl: promptAction,
        url: '/api/v1/me/account', init: {
        method: 'DELETE', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ confirmation: CONFIRMATION, expected_account_id: profile.id }),
      } });
      if (!response.ok || !result?.ok || !result.deleted) {
        if (result?.error === 'account_changed' || result?.error === 'account_confirmation_required') {
          accountChanged = true;
          status.textContent = 'Сеанс изменился. Откройте настройки профиля заново. Аккаунт не удалён.';
          return;
        }
        if (result?.error === 'fresh_authentication_required') {
          status.textContent = stepUpFailureMessage(stepUpError, retryAfterSeconds);
          return;
        }
        if (result?.error === 'last_school_admin') {
          status.textContent = 'Это последний администратор школы. Сначала назначьте другого администратора.';
          return;
        }
        throw new Error('account_delete_failed');
      }
      section.replaceChildren(node(document, 'h2', '', 'Аккаунт удалён'));
      const done = node(document, 'p', 'ru-note', 'Данные и приватные файлы аккаунта удалены. Завершаем сеанс…');
      done.setAttribute('role', 'status'); done.setAttribute('aria-live', 'polite'); section.append(done);
      announceSessionEnd(document.defaultView);
      try {
        const logout = await fetchImpl('/auth/yandex/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
        if (logout.ok) location?.reload?.();
        else done.textContent = 'Аккаунт удалён. Не удалось завершить сеанс; закройте эту страницу.';
      } catch { done.textContent = 'Аккаунт удалён. Не удалось завершить сеанс; закройте эту страницу.'; }
    } catch {
      status.textContent = 'Не удалось завершить удаление. Проверьте подключение; повторите попытку только после проверки статуса аккаунта.';
    } finally { button.disabled = accountChanged; }
  });

  return profile;
}

if (globalThis.document) void initializeAccountWorkflow();
