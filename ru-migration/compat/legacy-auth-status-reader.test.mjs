import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresLegacyAuthStatusReader } from './legacy-auth-status-reader.mjs';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', now = 1800000000000;
function fixture(rows, failure = '') {
  const calls = [];
  const client = { async query(sql, values) {
    calls.push({ sql, values }); if (failure && sql.includes(failure)) throw Error('private source error');
    return { rows };
  }, release() { calls.push({ sql: 'RELEASE' }); } };
  return { calls, read: createPostgresLegacyAuthStatusReader({ pool: { connect: async () => client }, now: () => now }) };
}
const row = { id: user, deleted_at: null, banned_until: null, is_anonymous: false };
test('reads only minimal status in a bounded read-only transaction', async () => {
  const f = fixture([row]);
  assert.deepEqual(await f.read(user), { deletedAt: null, bannedUntil: null, isAnonymous: false, checkedAt: now / 1000 });
  assert.match(f.calls[0].sql, /READ ONLY/); assert.match(f.calls[1].sql, /statement_timeout/);
  assert.deepEqual(f.calls[2].values, [user]); assert.match(f.calls[2].sql, /FROM auth\.users WHERE id = \$1::uuid/);
  assert.doesNotMatch(f.calls[2].sql, /email|password|token|metadata/i);
  assert.deepEqual(f.calls.slice(-2).map(x => x.sql), ['COMMIT', 'RELEASE']);
});
test('rejects missing, ambiguous, malformed and mismatched users with rollback', async () => {
  for (const rows of [[], [row, row], [{ ...row, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }],
    [{ ...row, is_anonymous: null }], [{ ...row, deleted_at: 'invalid' }], [{ ...row, email: 'unexpected' }]]) {
    const f = fixture(rows); assert.equal(await f.read(user), null);
    assert.deepEqual(f.calls.slice(-2).map(x => x.sql), ['ROLLBACK', 'RELEASE']);
  }
});
test('rejects invalid IDs before connecting and releases on query failure', async () => {
  const f = fixture([row], 'FROM auth.users'); assert.equal(await f.read('invalid'), null); assert.equal(f.calls.length, 0);
  assert.equal(await f.read(user), null); assert.deepEqual(f.calls.slice(-2).map(x => x.sql), ['ROLLBACK', 'RELEASE']);
});
