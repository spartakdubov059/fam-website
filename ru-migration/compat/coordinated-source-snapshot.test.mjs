import test from 'node:test';
import assert from 'node:assert/strict';
import { withCoordinatedSourceSnapshot } from './coordinated-source-snapshot.mjs';

function fixture(id = '00000003-0000001B-1') {
  const calls = [], releases = [];
  const pool = { async connect() { return {
    async query(sql, params) { calls.push([sql, params]); return { rows: [{ snapshot_id: id }] }; },
    release(discard) { releases.push(discard); },
  }; }};
  return { pool, calls, releases };
}
const begin = 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY';

test('exporters import the keeper snapshot before their first read', async () => {
  const f = fixture();
  const value = await withCoordinatedSourceSnapshot(f.pool, async pool => {
    const client = await pool.connect();
    await assert.rejects(client.query('SELECT 1'), /BEGIN_REQUIRED/);
    await client.query(begin); await client.query('SELECT 2'); await client.query('COMMIT'); client.release();
    return 42;
  });
  assert.equal(value, 42);
  assert.ok(f.calls.findIndex(([s]) => s.startsWith('SET TRANSACTION SNAPSHOT')) < f.calls.findIndex(([s]) => s === 'SELECT 2'));
  assert.equal(f.calls.at(-1)[0], 'ROLLBACK');
  assert.deepEqual(f.releases, [false, false]);
});

test('rejects unsafe IDs and closes leaked clients on failure', async () => {
  const bad = fixture("x'; DROP TABLE x;--");
  await assert.rejects(withCoordinatedSourceSnapshot(bad.pool, () => {}), /INVALID_EXPORTED_SNAPSHOT_ID/);
  const f = fixture();
  let escaped;
  await assert.rejects(withCoordinatedSourceSnapshot(f.pool, async pool => {
    escaped = await pool.connect(); await escaped.query(begin);
  }), /CLIENT_LEAK/);
  await assert.rejects(escaped.query('SELECT 1'), /CLOSED/);
  assert.deepEqual(f.releases, [true, false]);
});

test('refuses writes and closes scope after callback failure', async () => {
  const f = fixture(); let scoped;
  await assert.rejects(withCoordinatedSourceSnapshot(f.pool, async pool => {
    scoped = pool; const client = await pool.connect(); await client.query(begin);
    await assert.rejects(client.query('UPDATE x SET y=1'), /READ_REQUIRED/);
    await client.query('ROLLBACK'); client.release(); throw Error('failed export');
  }), /failed export/);
  await assert.rejects(scoped.connect(), /CLOSED/);
});

test('expires while waiting for a pooled connection and discards a late arrival', async () => {
  let deliver, discarded;
  const pool = { connect: () => new Promise(resolve => { deliver = resolve; }) };
  await assert.rejects(withCoordinatedSourceSnapshot(pool, () => assert.fail('must not start'),
    { maxDurationMs: 1000 }), /SOURCE_SNAPSHOT_EXPIRED/);
  deliver({ release(discard) { discarded = discard; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discarded, true);
});

test('a stalled exporter expires, discards open readers and revokes escaped scope', async () => {
  const f = fixture();
  let scoped, reader;
  await assert.rejects(withCoordinatedSourceSnapshot(f.pool, async pool => {
    scoped = pool;
    reader = await pool.connect();
    await reader.query(begin);
    await new Promise(() => {});
  }, { maxDurationMs: 1000 }), /SOURCE_SNAPSHOT_EXPIRED/);
  assert.deepEqual(f.releases, [true, false]);
  await assert.rejects(scoped.connect(), /CLOSED/);
  await assert.rejects(reader.query('SELECT 1'), /CLOSED/);
  reader.release();
  assert.deepEqual(f.releases, [true, false]);
});

test('a stalled keeper query discards its connection without waiting for rollback', async () => {
  const releases = [];
  const pool = { async connect() { return {
    query() { return new Promise(() => {}); },
    release(discard) { releases.push(discard); },
  }; } };
  await assert.rejects(withCoordinatedSourceSnapshot(pool, () => assert.fail('must not start'),
    { maxDurationMs: 1000 }), /SOURCE_SNAPSHOT_EXPIRED/);
  assert.deepEqual(releases, [true]);
});
