import { beginLegacyAccountLink, finishLegacyAccountLink } from '/legacy-account-link.js';
const el = id => document.getElementById(id);
const status = el('status');
async function post(path, body = {}) {
  const response = await fetch('/preview/link/' + path, { method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || !result.ok) throw Error('unavailable');
  return result;
}
function form(id, read) {
  return new Promise(resolve => {
    const node = el(id); node.hidden = false;
    node.addEventListener('submit', event => { event.preventDefault(); const value = read(); node.hidden = true; node.reset(); resolve(value); }, { once: true });
  });
}
el('login').onclick = async () => {
  try { await post('login'); el('step').disabled = false; el('login').disabled = true; status.textContent = 'Тестовый вход выполнен.'; }
  catch { status.textContent = 'Вход недоступен.'; }
};
el('mail').onclick = async () => {
  try { status.textContent = 'Тестовый код: ' + (await post('mail')).code; } catch { status.textContent = 'Почта недоступна.'; }
};
el('step').onclick = async () => {
  el('step').disabled = true;
  try {
    el('mail').disabled = false;
    const challengeId = await beginLegacyAccountLink({ legacyUserId: 'edededed-eded-4ded-8ded-edededed4444',
      confirmTarget: async () => { const code = await form('code-form', () => el('code').value); await post('step-up', { code }); },
      authorizeTarget: async id => { const consent = await form('consent-form', () => el('consent').checked);
        await post('authorize', { challengeId: id, consent }); } });
    await finishLegacyAccountLink({ challengeId, obtainLegacyProof: async id => {
      const password = await form('source-form', () => el('password').value);
      return (await post('source-proof', { challengeId: id, password })).proof;
    } });
    el('open').disabled = false; status.textContent = 'Аккаунт связан. Исходный ID сохранён.';
  } catch { status.textContent = 'Связывание не завершено. Начните новый тестовый вход.'; el('login').disabled = false; }
};
