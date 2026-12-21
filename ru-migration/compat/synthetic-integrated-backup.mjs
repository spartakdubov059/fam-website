import { createHash, timingSafeEqual } from 'node:crypto';
import { encodeSyntheticStateBackup, decodeSyntheticStateBackup, verifySyntheticStateAcceptance } from './synthetic-state-backup-envelope.mjs';
import { compareSyntheticOperationalSnapshots } from './synthetic-operational-migration.mjs';

// Synthetic-only v4 binds operational records to the same snapshot and accounts.
const max = 8 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === keys.length && keys.every(key => Object.hasOwn(x, key));
function validateArchive(snapshot, state, operational) {
  const source = { snapshot, state, operational };
  const target = { ...source, snapshot: { ...snapshot, accounts: snapshot.accounts.map(row =>
    ({ ...row, issuer: 'https://synthetic.invalid', subject: row.user_id })) } };
  return verifySyntheticIntegratedAcceptance({ source, target, restored: source }).ok;
}

function checkLinks(snapshot, operational) {
  if (operational?.snapshot_id !== snapshot?.snapshot_id || !Array.isArray(snapshot?.accounts)) return false;
  const accounts = new Map(snapshot.accounts.map(row => [row.user_id, row.school_id]));
  for (const section of ['notifications', 'suspensions', 'deletion_requests', 'role_requests']) {
    if (!Array.isArray(operational[section]) || operational[section].some(row =>
      !accounts.has(row.user_id) || accounts.get(row.user_id) !== row.school_id)) return false;
  }
  for (const section of ['admin_audit', 'safety_incidents']) {
    if (!Array.isArray(operational[section]) || operational[section].some(row =>
      !accounts.has(row.actor_id) || accounts.get(row.actor_id) !== row.school_id)) return false;
  }
  return true;
}

export function verifySyntheticIntegratedAcceptance(input) {
  const sides = ['source', 'target', 'restored'];
  if (!exact(input, sides) || !sides.every(side => exact(input[side], ['snapshot', 'state', 'operational'])))
    return fail('INVALID_INTEGRATED_INPUT');
  const core = verifySyntheticStateAcceptance(Object.fromEntries(sides.map(side =>
    [side, { snapshot: input[side].snapshot, state: input[side].state }])));
  if (!core.ok) return core;
  const { source, target, restored } = input;
  const operational = compareSyntheticOperationalSnapshots(source.operational, target.operational, restored.operational);
  if (!operational.ok) return operational;
  for (const side of sides) {
    if (!checkLinks(input[side].snapshot, input[side].operational)) return fail('OPERATIONAL_ACCOUNT_LINK_MISMATCH');
  }
  return { ...core, code: 'SYNTHETIC_INTEGRATED_ACCEPTANCE_PASS', operational_digest: operational.inventory_digest };
}

export function encodeSyntheticIntegratedBackup(snapshot, objects, state, operational) {
  try {
    if (!validateArchive(snapshot, state, operational))
      return fail('INVALID_INTEGRATED_SNAPSHOT');
    const inner = encodeSyntheticStateBackup(snapshot, objects, state);
    if (!inner.ok) return inner;
    const bytes = Buffer.from(JSON.stringify({ version: 4, archive: inner.bytes.toString('base64'), operational }));
    if (bytes.length > max) return fail('BACKUP_TOO_LARGE');
    return { ok: true, bytes, sha256: hash(bytes), live_cutover_authorized: false };
  } catch { return fail('INVALID_INTEGRATED_SNAPSHOT'); }
}

export function decodeSyntheticIntegratedBackup(bytes, expectedSha256) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > max
      || typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) return fail('INVALID_BACKUP_INPUT');
  if (!timingSafeEqual(Buffer.from(hash(bytes), 'hex'), Buffer.from(expectedSha256, 'hex'))) return fail('BACKUP_DIGEST_MISMATCH');
  try {
    const env = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!exact(env, ['version', 'archive', 'operational']) || env.version !== 4 || typeof env.archive !== 'string')
      return fail('UNSUPPORTED_BACKUP_FORMAT');
    const inner = Buffer.from(env.archive, 'base64');
    if (inner.toString('base64') !== env.archive) return fail('INVALID_BACKUP_FORMAT');
    const restored = decodeSyntheticStateBackup(inner, hash(inner));
    if (!restored.ok) return restored;
    if (!validateArchive(restored.snapshot, restored.state, env.operational))
      return fail('INVALID_INTEGRATED_SNAPSHOT');
    return { ...restored, operational: env.operational };
  } catch { return fail('INVALID_BACKUP_FORMAT'); }
}
