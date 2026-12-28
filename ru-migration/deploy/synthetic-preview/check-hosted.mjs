import { pathToFileURL } from 'node:url';

// Read-only acceptance check for an explicitly authorized synthetic preview.
export async function checkHostedPreview(origin, token, { allowLoopback = false } = {}) {
  const url = new URL(origin);
  const loopback = allowLoopback && url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((!loopback && url.protocol !== 'https:') || url.origin !== origin ||
      url.username || url.password || !/^[A-Za-z0-9_-]{43,}$/.test(token || '')) {
    throw Error('INVALID_CONFIGURATION');
  }
  const request = (path, authenticated) => fetch(origin + path, {
    redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: authenticated ? { authorization: 'Basic ' + Buffer.from('demo:' + token).toString('base64') } : {},
  });
  const denied = await request('/', false);
  if (denied.status !== 401 || !/^Basic /i.test(denied.headers.get('www-authenticate') || ''))
    throw Error('ACCESS_GATE_NOT_CONFIRMED');
  await denied.body?.cancel();
  const health = await request('/api/health', true);
  if (health.status !== 200 || !health.headers.get('content-type')?.includes('application/json'))
    throw Error('HEALTH_NOT_CONFIRMED');
  const state = await health.json();
  if (state.mode !== 'synthetic-ephemeral-preview' || state.ready !== true || state.production_ready !== false)
    throw Error('SYNTHETIC_MODE_NOT_CONFIRMED');
  const home = await request('/', true);
  if (home.status !== 200 || !home.headers.get('content-type')?.includes('text/html') ||
      !home.headers.get('cache-control')?.includes('no-store'))
    throw Error('HOME_NOT_CONFIRMED');
  await home.body?.cancel();
  return { accessGate: true, syntheticHealth: true, home: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await checkHostedPreview(process.env.FAM_RU_PREVIEW_ORIGIN,
      process.env.FAM_RU_PREVIEW_ACCESS_TOKEN)));
  } catch {
    // Never print credentials, URLs, response bodies or network exception details.
    console.error('PREVIEW_CHECK_FAILED');
    process.exitCode = 1;
  }
}
