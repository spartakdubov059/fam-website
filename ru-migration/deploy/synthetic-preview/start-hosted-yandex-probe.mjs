import { pathToFileURL } from 'node:url';
import { createHostedYandexProbe } from './yandex-id-probe.mjs';

// Separate opt-in process. Never started by the normal preview entry point.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = process.env;
    const port = Number(env.PORT || 8080);
    if (env.FAM_RU_HOSTED_OAUTH_PROBE !== '1' || !Number.isInteger(port) || port < 1024 || port > 65535)
      throw Error('INVALID_PROBE_CONFIGURATION');
    const { server } = createHostedYandexProbe({
      clientId: env.FAM_RU_YANDEX_CLIENT_ID,
      origin: env.FAM_RU_PROBE_ORIGIN,
      accessToken: env.FAM_RU_PREVIEW_ACCESS_TOKEN,
      trustedTlsProxy: env.FAM_RU_PREVIEW_TRUST_TLS_PROXY === '1',
    });
    server.on('error', () => { console.error('PROBE_LISTEN_FAILED'); process.exitCode = 1; });
    server.listen(port, '0.0.0.0', () => console.log('Isolated OAuth probe listening behind trusted TLS proxy'));
  } catch { console.error('INVALID_PROBE_CONFIGURATION'); process.exitCode = 1; }
}
