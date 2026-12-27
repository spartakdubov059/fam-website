export function waitForLinkForm(document, id, read) {
  const form = document.getElementById(id), cancel = document.getElementById('cancel');
  form.hidden = false; cancel.hidden = false;
  return new Promise((resolve, reject) => {
    function finish() {
      form.removeEventListener('submit', submit); cancel.removeEventListener('click', abort);
      form.reset(); form.hidden = true; cancel.hidden = true;
    }
    function submit(event) {
      event.preventDefault();
      try { const value = read(); finish(); resolve(value); } catch (error) { finish(); reject(error); }
    }
    function abort() { finish(); reject(new Error('link_cancelled')); }
    form.addEventListener('submit', submit); cancel.addEventListener('click', abort);
  });
}
if (globalThis.document) {
const { beginLegacyAccountLink, finishLegacyAccountLink, confirmTargetByEmail } = await import('/legacy-account-link.js');
const login = document.getElementById('login'), link = document.getElementById('link'), status = document.getElementById('status');
const waitForForm = (id, read) => waitForLinkForm(document, id, read);
async function local(path, body) {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error('local_demo_failed');
  return result;
}
login.addEventListener('click', async () => {
  login.disabled = true;
  try {
    const response = await fetch('/local-session', { method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'account=link' });
    if (!response.ok) throw new Error('login_failed');
    link.disabled = false; status.textContent = 'Тестовый вход выполнен.';
  } catch { status.textContent = 'Не удалось войти.'; }
  finally { login.disabled = false; }
});
link.addEventListener('click', async () => {
  link.disabled = true;
  let stage = 'подтверждение почты';
  try {
    const challengeId = await beginLegacyAccountLink({ legacyUserId: 'edededed-eded-4ded-8ded-edededed4444',
      confirmTarget: () => confirmTargetByEmail({ readCode: () => {
        status.textContent = 'Код отправлен на тестовую почту.';
        return waitForForm('code-form', () => document.getElementById('code').value);
      } }),
      authorizeTarget: async challengeId => {
        stage = 'согласие на связывание';
        await waitForForm('consent-form', () => true);
        await local('/local-link/authorize', { challengeId });
      } });
    await finishLegacyAccountLink({ challengeId, obtainLegacyProof: async challengeId => {
      stage = 'подтверждение старого аккаунта';
      status.textContent = 'Для стенда используйте пароль synthetic-only.';
      const password = await waitForForm('source-form', () => document.getElementById('password').value);
      const proof = (await local('/local-link/source-proof', { challengeId, password })).proof;
      stage = 'проверка доказательств';
      return proof;
    } });
    status.textContent = 'Тестовый аккаунт связан. Исходный ID сохранён.';
  } catch (error) { status.textContent = error.message === 'link_cancelled'
    ? 'Попытка отменена. Аккаунты не изменены.' : `Связывание не подтверждено. Этап — ${stage}. Повторите позже.`; }
  finally { link.disabled = false; }
});
}
