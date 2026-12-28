// Source reauthentication and target authorization must be supplied by a trusted
// deployment adapter. Tokens stay in memory and never enter browser storage.
async function post(fetchImpl, path, body) {
  const response = await fetchImpl(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  let result; try { result = await response.json(); } catch { result = null; }
  if (!response.ok || result?.ok !== true) throw new Error('link_unavailable');
  return result;
}

export async function beginLegacyAccountLink({ legacyUserId, confirmTarget, authorizeTarget, fetchImpl = globalThis.fetch }) {
  if (typeof legacyUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(legacyUserId)
      || typeof confirmTarget !== 'function' || typeof authorizeTarget !== 'function') throw new Error('link_unavailable');
  await confirmTarget();
  const { challengeId } = await post(fetchImpl, '/api/v1/account-link/challenge', { legacyUserId });
  if (!/^[a-f0-9]{64}$/.test(challengeId || '')) throw new Error('link_unavailable');
  await authorizeTarget(challengeId);
  return challengeId;
}

export async function finishLegacyAccountLink({ challengeId, obtainLegacyProof, fetchImpl = globalThis.fetch }) {
  if (typeof challengeId !== 'string' || !/^[a-f0-9]{64}$/.test(challengeId) || typeof obtainLegacyProof !== 'function') {
    throw new Error('link_unavailable');
  }
  const legacyProof = await obtainLegacyProof(challengeId);
  if (typeof legacyProof !== 'string' || legacyProof.length < 20 || legacyProof.length > 8192) throw new Error('link_unavailable');
  await post(fetchImpl, '/api/v1/account-link/confirm', { challengeId, legacyProof });
}

export async function confirmTargetByEmail({ fetchImpl = globalThis.fetch, readCode,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onWait = () => {} } = {}) {
  if (typeof readCode !== 'function') throw new Error('link_unavailable');
  const path = '/api/v1/me/step-up/email';
  const send = async () => {
    const response = await fetchImpl(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ action: 'send' }) });
    let body; try { body = await response.json(); } catch { body = null; }
    return { response, body };
  };
  let { response: sent, body: result } = await send();
  // A fresh OAuth session needs its own confirmation. Respect the server's
  // resend cooldown and retry once within the bounded challenge lifetime.
  if (!sent.ok && result?.error === 'email_send_cooldown'
      && Number.isSafeInteger(result.retry_after_seconds)
      && result.retry_after_seconds > 0 && result.retry_after_seconds <= 60) {
    onWait(result.retry_after_seconds);
    await wait((result.retry_after_seconds + 1) * 1000);
    ({ response: sent, body: result } = await send());
  }
  // A code sent in another tab can be used without sending another email.
  if ((!sent.ok || result?.ok !== true) && result?.error !== 'verification_code_already_sent') throw new Error('link_unavailable');
  const code = await readCode();
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) throw new Error('confirmation_cancelled');
  await post(fetchImpl, path, { action: 'verify', code: code.trim() });
}

// Reading a ticket must never create a new request. Both operations require
// fresh confirmation of the current target session.
export async function accountRecoveryTicket({ create = false, fetchImpl = globalThis.fetch, readCode } = {}) {
  if (typeof create !== 'boolean') throw new Error('recovery_unavailable');
  await confirmTargetByEmail({ fetchImpl, readCode });
  const response = await fetchImpl('/api/v1/account-recovery/request', {
    method: create ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
  });
  let result; try { result = await response.json(); } catch { result = null; }
  const ticketId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!response.ok || result?.ok !== true
      || !(result.ticket === null && result.status === null && !create
        || typeof result.ticket === 'string' && ticketId.test(result.ticket) && result.status === 'pending')) {
    throw new Error('recovery_unavailable');
  }
  return { ticket: result.ticket, status: result.status };
}
