async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

export function stepUpFailureMessage(code, retryAfterSeconds) {
  if (code === 'code_entry_cancelled') return 'Подтверждение отменено. Изменений нет.';
  if (code === 'email_send_cooldown' || code === 'email_send_rate_limited') {
    const seconds = Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0 && retryAfterSeconds <= 3600
      ? ` Повторите через ${retryAfterSeconds} сек.` : ' Повторите позже.';
    return 'Достигнут лимит отправки писем. Изменений нет.' + seconds;
  }
  if (['invalid_verification_code', 'verification_code_expired', 'verification_code_locked'].includes(code))
    return 'Код не принят или истёк. Изменений нет. Проверьте код и лимит отправки.';
  return 'Не удалось подтвердить действие по почте. Изменений нет.';
}

export async function requestWithEmailStepUp({ fetchImpl = globalThis.fetch, url, init, promptImpl = globalThis.prompt } = {}) {
  if (typeof fetchImpl !== 'function' || typeof url !== 'string' || !init || typeof init !== 'object') {
    throw new TypeError('step-up request configuration is required');
  }
  const firstResponse = await fetchImpl(url, init);
  const firstResult = await readJson(firstResponse);
  if (firstResult?.error !== 'fresh_authentication_required') return { response: firstResponse, result: firstResult };

  const sent = await fetchImpl('/api/v1/me/step-up/email', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ action: 'send' }) });
  const sendResult = await readJson(sent);
  // An unexpired challenge may already have been delivered in another tab.
  // Verify that code without sending another message or weakening the limit.
  const existingChallenge = sendResult?.error === 'verification_code_already_sent';
  if ((!sent.ok || sendResult?.ok !== true) && !existingChallenge) {
    return { response: firstResponse, result: firstResult, stepUpError: sendResult?.error || 'step_up_unavailable',
      retryAfterSeconds: Number.isSafeInteger(sendResult?.retry_after_seconds) ? sendResult.retry_after_seconds : null };
  }
  if (typeof promptImpl !== 'function') return { response: firstResponse, result: firstResult, stepUpError: 'code_entry_unavailable' };
  const code = promptImpl('Введите шестизначный код из письма для подтверждения действия. Код действует 10 минут.');
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
    return { response: firstResponse, result: firstResult, stepUpError: 'code_entry_cancelled' };
  }
  const verified = await fetchImpl('/api/v1/me/step-up/email', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ action: 'verify', code: code.trim() }) });
  const verifyResult = await readJson(verified);
  if (!verified.ok || verifyResult?.ok !== true) {
    return { response: firstResponse, result: firstResult, stepUpError: verifyResult?.error || 'code_verification_failed' };
  }
  const response = await fetchImpl(url, init);
  return { response, result: await readJson(response), stepUpError: response.status === 403 ? 'step_up_retry_rejected' : null };
}
