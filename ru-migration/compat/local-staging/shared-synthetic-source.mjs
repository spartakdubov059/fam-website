import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Opt-in only. This source is a known disposable loopback preview, never a cloud DB.
const SOURCE_BUILD = '107940985ae88ca5c0d1e14dfab470fad7751946';
const SOURCE_SCHEMA = '124c06a1d0c2a0406971c00edb5ebbdacf84e29568e4d67518395f58cc51cf36';

export async function syntheticSchemaDigest(root = fileURLToPath(new URL('../../../', import.meta.url))) {
  const directory = 'ru-migration/app/backend/schema';
  // The pinned source build predates this RU-only intake table. Its schema
  // must retain the original digest; target schema health checks table 59.
  const names = (await readdir(join(root, directory)))
    .filter(name => name.endsWith('.yql') && name !== '59_account_recovery_requests.yql').sort();
  const files = names.map(name => directory + '/' + name).concat([
    'legacy-account-link-schema', 'synthetic-migration-checkpoint-schema', 'legacy-agent-event-archive',
  ].map(name => 'ru-migration/compat/' + name + '.yql'));
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file + '\0');
    hash.update(await readFile(join(root, file)));
  }
  return hash.digest('hex');
}

export async function verifySharedSyntheticSource({ runId, httpPort, ydbPort, fetchImpl = fetch, root } = {}) {
  if (!/^[a-f0-9]{32}$/.test(runId || '') || httpPort !== 4230 || ydbPort !== 2228)
    throw Error('Explicit local synthetic source and fixed loopback ports required');
  if (await syntheticSchemaDigest(root) !== SOURCE_SCHEMA) throw Error('Synthetic source schema differs');
  const get = path => fetchImpl('http://127.0.0.1:4228' + path, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  const [identity, build, health] = await Promise.all([get('/local-ready'), get('/local-build'), get('/api/health')]);
  if (!identity.ok || !build.ok || ![200, 503].includes(health.status) || await identity.text() !== runId
      || await build.text() !== SOURCE_BUILD) throw Error('Synthetic source identity differs');
  const state = await health.json();
  if (state.mode !== 'local-synthetic' || state.services?.database !== true || state.services?.auth !== 'synthetic-only')
    throw Error('Synthetic source is unavailable');
}
