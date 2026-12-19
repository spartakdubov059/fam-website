import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const HOSTS = new Set(['pravo.gov.ru', 'www.pravo.gov.ru', 'publication.pravo.gov.ru', 'mintrud.gov.ru']);
const IDS = new Set(['152-fz', '149-fz', '436-fz', 'civil-code', 'security-requirements', 'rkn-orders']);
const MAX_BYTES = 16 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = code => ({ ok: false, code, legal_approval: false });

function sourceUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.port || url.username
      || url.password || url.search || url.hash || url.pathname === '/') return null;
    return url.href;
  } catch { return null; }
}

function registryEntries(registry) {
  if (!Array.isArray(registry) || !registry.length || registry.length > IDS.size) return null;
  const seen = new Set();
  const entries = [];
  for (const item of registry) {
    if (!item || Object.keys(item).sort().join(',') !== 'id,url' || !IDS.has(item.id)
      || seen.has(item.id)) return null;
    const url = sourceUrl(item.url);
    if (!url) return null;
    seen.add(item.id);
    entries.push({ id: item.id, url });
  }
  return entries;
}

async function bodyDigest(response) {
  if (!response.ok || !response.body?.getReader) throw Error('unavailable');
  const length = response.headers?.get('content-length');
  if (length !== null && length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES))
    throw Error('too_large');
  const reader = response.body.getReader();
  const digest = createHash('sha256');
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw Error('too_large');
      digest.update(value);
    }
    if (!bytes) throw Error('empty');
    return { sha256: digest.digest('hex'), bytes };
  } finally { await reader.cancel().catch(() => {}); }
}

// Read-only, explicitly invoked research. The registry must be reviewed by a
// human. Byte equality cannot establish the validity or applicability of law.
export async function inspectLegalSources({ registry, previous, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const entries = registryEntries(registry);
  if (!entries || typeof fetchImpl !== 'function' || typeof now !== 'function') return fail('INVALID_REGISTRY');
  let checkedAt;
  try { checkedAt = new Date(now()).toISOString(); } catch { return fail('INVALID_CLOCK'); }
  const baseline = new Map();
  if (previous !== undefined) {
    if (previous?.schema_version !== 1 || !Array.isArray(previous.sources)) return fail('INVALID_BASELINE');
    for (const row of previous.sources) {
      if (!row || !IDS.has(row.id) || baseline.has(row.id) || !sourceUrl(row.url)
        || !validDigest(row.sha256)) return fail('INVALID_BASELINE');
      baseline.set(row.id, row);
    }
    if (baseline.size !== entries.length || entries.some(row => baseline.get(row.id)?.url !== row.url))
      return fail('BASELINE_SCOPE_MISMATCH');
  }
  const sources = [];
  for (const entry of entries) {
    try {
      const response = await fetchImpl(entry.url, { method: 'GET', redirect: 'error',
        credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (response.redirected || (response.url && response.url !== entry.url)) throw Error('redirect');
      const measured = await bodyDigest(response);
      const old = baseline.get(entry.id);
      sources.push({ ...entry, ...measured, status: !old ? 'baseline_required'
        : old.sha256 === measured.sha256 ? 'unchanged' : 'changed' });
    } catch { sources.push({ ...entry, sha256: null, bytes: null, status: 'unavailable' }); }
  }
  const complete = sources.every(row => row.status !== 'unavailable');
  return { schema_version: 1, checked_at: checkedAt, sources, complete,
    review_required: true, legal_approval: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [registryFile, baselineFile] = process.argv.slice(2);
    if (!registryFile || process.argv.length > 4) throw Error('arguments');
    const registry = JSON.parse(await readFile(registryFile, 'utf8'));
    const previous = baselineFile ? JSON.parse(await readFile(baselineFile, 'utf8')) : undefined;
    const receipt = await inspectLegalSources({ registry, previous });
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = !receipt.complete ? 2 : receipt.sources.some(row => row.status !== 'unchanged') ? 1 : 0;
  } catch { console.error('INVALID_MONITOR_INPUT'); process.exitCode = 2; }
}
