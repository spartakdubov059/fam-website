import assert from 'node:assert/strict';
import pg from 'pg';
import { exportCoordinatedSources } from './coordinated-source-exports.mjs';
import { createPostgresNotificationReadSnapshotReader, exportLegacyNotificationReads } from './notification-read-source-export.mjs';
import { withCoordinatedSourceSnapshot } from './coordinated-source-snapshot.mjs';
import { createPostgresFavoriteSnapshotReader, exportLegacyFavorites } from './favorite-source-export.mjs';

if (process.env.FAM_RU_SYNTHETIC_POSTGRES !== '1') throw Error('Disposable PostgreSQL only');
const base = { host:'127.0.0.1', port:55432, database:'synthetic_famru' };
const admin = new pg.Pool({ ...base, user:'postgres', password:'synthetic-local-only' });
const reader = new pg.Pool({ ...base, user:'synthetic_snapshot_reader', password:'synthetic-snapshot-only', max:4 });
const user = '12345678-1234-4234-8234-123456789abc';
const listing = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id = '12345678-1234-4234-8234-123456789001';
const catalogs = {profiles:[{user_id:user}], listings:[{listing_id:listing}]};
try {
  await admin.query(`CREATE TABLE public.favorites(id uuid PRIMARY KEY,user_id uuid,listing_id uuid,created_at timestamptz);
    CREATE TABLE public.synthetic_snapshot_links(id uuid PRIMARY KEY, label text NOT NULL);
    CREATE TABLE public.notification_reads(user_id uuid,notification_key text,read_at timestamptz, PRIMARY KEY(user_id,notification_key));
    CREATE ROLE synthetic_snapshot_reader LOGIN PASSWORD 'synthetic-snapshot-only';
    GRANT SELECT ON public.favorites, public.synthetic_snapshot_links, public.notification_reads TO synthetic_snapshot_reader;`);
  await admin.query('INSERT INTO public.favorites VALUES($1,$2,$3,$4)',[id,user,listing,'2026-12-01T10:00:00.123456Z']);
  await admin.query('INSERT INTO public.synthetic_snapshot_links VALUES($1,$2)',[listing,'before']);
  await admin.query('INSERT INTO public.notification_reads VALUES($1,$2,$3)',[user,'synthetic:notice','2026-12-01T10:00:00.123456Z']);
  await assert.rejects(reader.query('UPDATE public.favorites SET created_at=NULL'));
  await admin.query(`CREATE TABLE public.synthetic_rls_guard(id uuid PRIMARY KEY);
    INSERT INTO public.synthetic_rls_guard VALUES ('12345678-1234-4234-8234-123456789001');
    ALTER TABLE public.synthetic_rls_guard ENABLE ROW LEVEL SECURITY;
    CREATE POLICY hide_rows ON public.synthetic_rls_guard FOR SELECT USING (false);
    GRANT SELECT ON public.synthetic_rls_guard TO synthetic_snapshot_reader;`);
  assert.equal((await reader.query('SELECT id FROM public.synthetic_rls_guard')).rows.length,0);
  await withCoordinatedSourceSnapshot(reader, async scoped => {
    const client = await scoped.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await assert.rejects(client.query('SELECT id FROM public.synthetic_rls_guard'), error => error.code === '42501');
      await client.query('ROLLBACK');
    } finally { client.release(); }
  });
  await withCoordinatedSourceSnapshot(reader, async scoped => {
    const guarded = await scoped.connect();
    try {
      await guarded.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await assert.rejects(guarded.query('SELECT 1; COMMIT; SELECT 2'), /READ_REQUIRED/);
      assert.equal((await guarded.query('SELECT $1::text AS value;', ['a;b'])).rows[0].value, 'a;b');
      await guarded.query('COMMIT');
    } finally { guarded.release(); }
    const source = createPostgresFavoriteSnapshotReader(scoped);
    const before = await exportLegacyFavorites({snapshotReader:source,...catalogs,pageSize:1});
    assert.equal(before.ok,true,JSON.stringify(before));
    const readLink = async () => {
      const client = await scoped.connect();
      try {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await client.query('SELECT label FROM public.synthetic_snapshot_links WHERE id=$1',[listing]);
        await client.query('COMMIT'); return result.rows[0].label;
      } finally { client.release(); }
    };
    assert.equal(await readLink(),'before');
    await admin.query("UPDATE public.synthetic_snapshot_links SET label='after' WHERE id=$1",[listing]);
    await admin.query("UPDATE public.favorites SET created_at='2026-12-01 10:00:00.123457+00' WHERE id=$1",[id]);
    const after = await exportLegacyFavorites({snapshotReader:source,...catalogs,pageSize:1});
    assert.equal(after.ok,true,JSON.stringify(after));
    assert.equal(await readLink(),'before');
    assert.equal(after.snapshot_digest,before.snapshot_digest);
    assert.equal(after.mapping.rows[0].created_at,'2026-12-01T10:00:00.123456Z');
  });
  const latest = await exportLegacyFavorites({snapshotReader:createPostgresFavoriteSnapshotReader(reader),...catalogs});
  assert.equal(latest.ok,true);
  assert.equal(latest.mapping.rows[0].created_at,'2026-12-01T10:00:00.123457Z');
  const batch = await exportCoordinatedSources({
    pool:reader, requiredTables:['public.favorites','public.notification_reads'], jobs:[
      {tables:['public.favorites'], async export(pool) {
        const result = await exportLegacyFavorites({snapshotReader:createPostgresFavoriteSnapshotReader(pool),...catalogs});
        await admin.query("UPDATE public.notification_reads SET read_at='2026-12-02 10:00:00+00' WHERE user_id=$1",[user]);
        return result;
      }},
      {tables:['public.notification_reads'], export(pool) {
        return exportLegacyNotificationReads({snapshotReader:createPostgresNotificationReadSnapshotReader(pool)});
      }},
    ],
  });
  assert.equal(batch.ok,true,JSON.stringify(batch));
  assert.equal(batch.exports[1].mapping.rows[0].read_at,'2026-12-01T10:00:00.123456Z');
  assert.equal(batch.live_import_authorized,false);
  console.log('POSTGRES_COORDINATED_SNAPSHOT_PASS: concurrent updates isolated; multi-statement escape rejected');
} finally { await reader.end(); await admin.end(); }
