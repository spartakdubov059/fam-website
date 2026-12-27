// Plain HTTP is permitted only for local rehearsal. Never follow redirects.
export function createRuQaBridge({ url, token } = {}) {
  let target;
  try { target = new URL(url); } catch { throw new Error('INVALID_QA_BRIDGE'); }
  const local = target.hostname === '127.0.0.1' || target.hostname === '[::1]';
  if ((target.protocol !== 'https:' && !(target.protocol === 'http:' && local))
      || target.username || target.password || target.search || target.hash
      || target.pathname !== '/api/v1/internal/coder-task'
      || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
    throw new Error('INVALID_QA_BRIDGE');
  return async body => {
    const response = await fetch(target, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json', 'x-fam-agent-token': token },
      body: JSON.stringify(body) });
    if (!response.ok) throw new Error('QA_BRIDGE_UNAVAILABLE');
    const text = await response.text();
    if (text.length > 10000) throw new Error('QA_BRIDGE_UNAVAILABLE');
    return JSON.parse(text);
  };
}
