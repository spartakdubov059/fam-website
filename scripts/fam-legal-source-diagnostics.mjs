import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { observeLegalPublications } from './fam-legal-publication-monitor.mjs';
import { probeLegalReference } from './fam-legal-reference-probe.mjs';

const ORIGINS = ['https://www.pravo.gov.ru/', 'https://pravo.gov.ru/',
  'https://rkn.gov.ru/', 'https://edu.gov.ru/', 'https://duma.gov.ru/'];

// Public endpoints only. No response bodies, exception messages or credentials.
export async function collectLegalDiagnostics({ fetchImpl = fetch, now = Date.now() } = {}) {
  const attempts = [], codes = [];
  const observation = await observeLegalPublications({
    now, diagnostic: code => codes.push(code),
    fetchImpl: async (url, options) => {
      const start = Date.now();
      try {
        const response = await fetchImpl(url, options);
        attempts.push({ status: 'http_' + response.status, elapsed_ms: Date.now() - start });
        return response;
      } catch (error) {
        attempts.push({ status: error?.name === 'TimeoutError' ? 'network_timeout' : 'network_error',
          elapsed_ms: Date.now() - start });
        throw error;
      }
    },
    record: async ({ ids }) => ({ observed_count: ids.length, new_count: null }),
  });
  const result = { observation, codes, attempts, reference: null, origins: [] };
  if (observation.state !== 'observed') {
    result.reference = await probeLegalReference({ fetchImpl });
    result.origins = await Promise.all(ORIGINS.map(async origin => {
      try {
        const response = await fetchImpl(origin, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        await response.body?.cancel();
        return { source: new URL(origin).hostname, status: 'http_' + response.status };
      } catch {
        return { source: new URL(origin).hostname, status: 'unavailable' };
      }
    }));
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('diagnostic_output_required');
  const result = await collectLegalDiagnostics();
  writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ state: result.observation.state, codes: result.codes }));
  if (result.observation.state !== 'observed') process.exitCode = 1;
}
