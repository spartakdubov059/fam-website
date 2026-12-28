import { pathToFileURL } from 'node:url';
import { createLocalYandexProbe } from './synthetic-preview/yandex-id-probe.mjs';
export { createLocalYandexProbe };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const port = Number(process.env.FAM_RU_PROBE_PORT || 4179);
    const { server, origin } = createLocalYandexProbe({ clientId: process.env.FAM_RU_YANDEX_CLIENT_ID, port });
    server.listen(port, '127.0.0.1', () => console.log('Local OAuth probe: ' + origin));
    server.on('error', () => { console.error('PROBE_LISTEN_FAILED'); process.exitCode = 1; });
  } catch { console.error('INVALID_PROBE_CONFIGURATION'); process.exitCode = 1; }
}
