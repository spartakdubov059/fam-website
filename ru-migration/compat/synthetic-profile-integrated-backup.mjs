import { createHash, timingSafeEqual } from 'node:crypto';
import { encodeSyntheticProfileBackup, decodeSyntheticProfileBackup, verifySyntheticProfileAcceptance } from './synthetic-profile-backup-envelope.mjs';
import { verifySyntheticIntegratedAcceptance } from './synthetic-integrated-backup.mjs';

// Version 5 includes profile details and operational history in one synthetic archive.
const max = 8 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));

export function verifySyntheticProfileIntegratedAcceptance(input) {
  const sides = ['source', 'target', 'restored'];
  if (!exact(input, sides) || !sides.every(k => exact(input[k], ['snapshot', 'state', 'profiles', 'operational'])))
    return fail('INVALID_PROFILE_INTEGRATED_INPUT');
  const project = fields => Object.fromEntries(sides.map(side =>
    [side, Object.fromEntries(fields.map(field => [field, input[side][field]]))]));
  const profiles = verifySyntheticProfileAcceptance(project(['snapshot', 'state', 'profiles']));
  if (!profiles.ok) return profiles;
  return verifySyntheticIntegratedAcceptance(project(['snapshot', 'state', 'operational']));
}

function validate(snapshot, state, profiles, operational) {
  const source = { snapshot, state, profiles, operational };
  const target = { ...source, snapshot: { ...snapshot, accounts: snapshot.accounts.map(row =>
    ({ ...row, issuer: 'https://synthetic.invalid', subject: row.user_id })) } };
  return verifySyntheticProfileIntegratedAcceptance({ source, target, restored: source }).ok;
}

export function encodeSyntheticProfileIntegratedBackup(snapshot, objects, state, profiles, operational) {
  try {
    if (!validate(snapshot, state, profiles, operational)) return fail('INVALID_PROFILE_INTEGRATED_SNAPSHOT');
    const inner = encodeSyntheticProfileBackup(snapshot, objects, state, profiles);
    if (!inner.ok) return inner;
    const bytes = Buffer.from(JSON.stringify({ version: 5, archive: inner.bytes.toString('base64'), operational }));
    return bytes.length > max ? fail('BACKUP_TOO_LARGE') : { ok: true, bytes, sha256: hash(bytes), live_cutover_authorized: false };
  } catch { return fail('INVALID_PROFILE_INTEGRATED_SNAPSHOT'); }
}

export function decodeSyntheticProfileIntegratedBackup(bytes, expectedSha256) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > max
      || typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) return fail('INVALID_BACKUP_INPUT');
  if (!timingSafeEqual(Buffer.from(hash(bytes), 'hex'), Buffer.from(expectedSha256, 'hex'))) return fail('BACKUP_DIGEST_MISMATCH');
  try {
    const env = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!exact(env, ['version', 'archive', 'operational']) || env.version !== 5 || typeof env.archive !== 'string')
      return fail('UNSUPPORTED_BACKUP_FORMAT');
    const inner = Buffer.from(env.archive, 'base64');
    if (inner.toString('base64') !== env.archive) return fail('INVALID_BACKUP_FORMAT');
    const restored = decodeSyntheticProfileBackup(inner, hash(inner));
    if (!restored.ok) return restored;
    if (!validate(restored.snapshot, restored.state, restored.profiles, env.operational))
      return fail('INVALID_PROFILE_INTEGRATED_SNAPSHOT');
    return { ...restored, operational: env.operational };
  } catch { return fail('INVALID_BACKUP_FORMAT'); }
}
