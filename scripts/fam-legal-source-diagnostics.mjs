import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { observeLegalPublications } from './fam-legal-publication-monitor.mjs';
import { probeLegalReference } from './fam-legal-reference-probe.mjs';

const ORIGINS = ['https://www.pravo.gov.ru/', 'https://pravo.gov.ru/',
  'https://rkn.gov.ru/', 'https://edu.gov.ru/', 'https://duma.gov.ru/'];

// Observed reachability is diagnostic only and never verifies publication.
export function classifyLegalSourceReachability({ observation, attempts, origins }) {
  if (observation?.state === 'observed') return 'publication_observed';
  if (!Array.isArray(attempts) || !attempts.length ||
      !Array.isArray(origins) || origins.length !== ORIGINS.length ||
      new Set(origins.map(row => row?.source)).size !== ORIGINS.length ||
      !ORIGINS.every(origin => origins.some(row => row?.source === new URL(origin).hostname))) return 'unconfirmed';
  if (attempts.some(row => /^http_[1-5]\d\d$/.test(row?.status || ''))) return 'source_http_response';
  if (!attempts.every(row => ['network_timeout', 'network_error'].includes(row?.status))) return 'unconfirmed';
  if (origins.every(row => row.status === 'unavailable')) return 'multiple_origins_unreachable';
  if (origins.some(row => /^http_[1-5]\d\d$/.test(row.status))) return 'source_unreachable_other_origin_responded';
  return 'unconfirmed';
}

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
  result.reachability = classifyLegalSourceReachability(result);
  return result;
}

// Only fixed diagnostic categories may be printed in CI logs.
export function summarizeLegalDiagnostics(result) {
  const states = new Set(['observed', 'unavailable']);
  const reachability = new Set(['publication_observed', 'source_http_response',
    'multiple_origins_unreachable', 'source_unreachable_other_origin_responded', 'unconfirmed']);
  const codes = new Set(['observed', 'source_timeout', 'source_network_error', 'source_http_error',
    'source_format_unrecognized', 'source_index_may_be_incomplete', 'source_format_error',
    'archive_record_unavailable', 'archive_record_invalid', 'archive_record_error']);
  return {
    state: states.has(result?.observation?.state) ? result.observation.state : 'unavailable',
    codes: Array.isArray(result?.codes) ? [...new Set(result.codes.filter(code => codes.has(code)))].slice(0, 10) : [],
    reachability: reachability.has(result?.reachability) ? result.reachability : 'unconfirmed',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('diagnostic_output_required');
  const result = await collectLegalDiagnostics();
  writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(summarizeLegalDiagnostics(result)));
  if (result.observation.state !== 'observed') process.exitCode = 1;
}
