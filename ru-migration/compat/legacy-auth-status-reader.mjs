import { resolveLegacyAuthStatus } from '../app/backend/services/legacy-profile-migration.mjs';

// Read-only source adapter. The caller must supply an explicitly authorized,
// restricted PostgreSQL pool. No connection is opened by this module itself.
const SQL = `SELECT id,
  CASE WHEN deleted_at IS NULL THEN NULL ELSE to_char(deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS deleted_at,
  CASE WHEN banned_until IS NULL THEN NULL ELSE to_char(banned_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS banned_until,
  is_anonymous FROM auth.users WHERE id = $1::uuid LIMIT 2`;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
export function createPostgresLegacyAuthStatusReader({ pool, now = Date.now } = {}) {
  if (typeof pool?.connect !== 'function' || typeof now !== 'function') throw new TypeError('read-only source pool required');
  return async function readAuthStatus(userId) {
    if (!uuid(userId)) return null;
    let client, transaction = false;
    try {
      client = await pool.connect();
      if (typeof client?.query !== 'function' || typeof client?.release !== 'function') return null;
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); transaction = true;
      await client.query("SET LOCAL statement_timeout = '3s'");
      const result = await client.query(SQL, [userId]);
      if (!Array.isArray(result?.rows) || result.rows.length !== 1) return null;
      const row = result.rows[0];
      if (!exact(row, ['id', 'deleted_at', 'banned_until', 'is_anonymous']) || row.id !== userId) return null;
      const milliseconds = now();
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return null;
      const checkedAt = Math.floor(milliseconds / 1000);
      const status = { deletedAt: row.deleted_at, bannedUntil: row.banned_until, isAnonymous: row.is_anonymous, checkedAt };
      if (!resolveLegacyAuthStatus(status, { nowSeconds: checkedAt }).ok) return null;
      await client.query('COMMIT'); transaction = false;
      return Object.freeze(status);
    } catch { return null; }
    finally {
      if (transaction) try { await client.query('ROLLBACK'); } catch { /* release still runs */ }
      try { client?.release?.(); } catch { /* pool owns connection disposal */ }
    }
  };
}
