const confirmButton = document.querySelector('#confirm');
const requestButton = document.querySelector('#request');
const statusText = document.querySelector('#status');
confirmButton.addEventListener('click', async () => {
  try {
    const response = await fetch('/preview/recovery/confirm', { method: 'POST' });
    if (!response.ok) throw Error();
    requestButton.disabled = false;
    statusText.textContent = 'Тестовый вход подтверждён.';
  } catch { statusText.textContent = 'Сначала войдите в тестовый аккаунт.'; }
});
requestButton.addEventListener('click', async () => {
  try {
    const response = await fetch('/api/v1/account-recovery/request', { method: 'POST' });
    const data = await response.json();
    if (!response.ok || !data.ticket) throw Error();
    statusText.textContent = 'Номер обращения: ' + data.ticket + '. Доступ к старым данным не предоставлен.';
  } catch { statusText.textContent = 'Подтвердите тестовый вход повторно.'; }
});
