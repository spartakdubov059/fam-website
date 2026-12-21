import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { createPostgresLegacyAuthStatusReader } from './legacy-auth-status-reader.mjs';

// Only the disposable container started by run-synthetic-postgres.sh is permitted.
if (process.env.FAM_RU_SYNTHETIC_POSTGRES !== '1') throw new Error('Use run-synthetic-postgres.sh');
const admin = new Pool({ host: '127.0.0.1', port: 55432, database: 'synthetic_famru', user: 'postgres', password: 'synthetic-local-only', max: 1 });
const restricted = new Pool({ host: '127.0.0.1', port: 55432, database: 'synthetic_famru', user: 'status_reader', password: 'synthetic-reader-only', max: 2 });
const active = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', banned = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
try {
  const db = await admin.query('SELECT current_database() AS name');
  assert.equal(db.rows[0].name, 'synthetic_famru');
  await admin.query(`CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz,
      is_anonymous boolean, email text, encrypted_password text);
    CREATE ROLE status_reader LOGIN PASSWORD 'synthetic-reader-only';
    GRANT USAGE ON SCHEMA auth TO status_reader;
    GRANT SELECT (id, deleted_at, banned_until, is_anonymous) ON auth.users TO status_reader;`);
  await admin.query(`INSERT INTO auth.users (id, banned_until, is_anonymous, email, encrypted_password)
    VALUES ($1, NULL, false, 'synthetic@example.test', 'synthetic-placeholder'),
           ($2, '2099-01-01T00:00:00Z', false, 'other@example.test', 'synthetic-placeholder')`, [active, banned]);
  const read = createPostgresLegacyAuthStatusReader({ pool: restricted });
  const status = await read(active); assert.equal(status.isAnonymous, false); assert.equal(status.bannedUntil, null);
  const blocked = await read(banned); assert.equal(blocked.bannedUntil, '2099-01-01T00:00:00.000000Z');
  assert.equal(await read('cccccccc-cccc-4ccc-8ccc-cccccccccccc'), null);
  await assert.rejects(restricted.query('SELECT email FROM auth.users'), error => error.code === '42501');
  await assert.rejects(restricted.query('SELECT encrypted_password FROM auth.users'), error => error.code === '42501');
  await assert.rejects(restricted.query('UPDATE auth.users SET is_anonymous = true'), error => error.code === '42501');
  console.log('POSTGRES_LEGACY_AUTH_STATUS_PASS: real read-only projection and restricted column grants');
} finally { await Promise.allSettled([admin.end(), restricted.end()]); }
