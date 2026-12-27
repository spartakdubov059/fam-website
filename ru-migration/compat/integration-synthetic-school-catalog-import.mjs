import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { mapLegacySchoolCatalog } from './school-catalog-migration.mjs';
import { exportPublicSchoolCatalog } from './school-catalog-source-export.mjs';
import { createSchoolCatalogYdbImporter } from './school-catalog-ydb-import.mjs';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const goodRows = [
  { id: 'synthetic-school-catalog-a', name: 'Синтетическая школа A', city: 'Москва' },
  { id: 'synthetic-school-catalog-b', name: 'Синтетическая школа B', city: null },
];
const rollbackRows = [
  { id: 'synthetic-school-catalog-0-new', name: 'Новая синтетическая школа', city: null },
  { id: 'synthetic-school-catalog-a', name: 'Изменённое имя', city: 'Москва' },
];
const fixtureIds = [...goodRows, ...rollbackRows].map(row => row.id);

// Synthetic Supabase-shaped source only. The disposable YDB rehearsal must
// exercise the complete export -> stable mapping -> target import path.
function createSyntheticSource(rows) {
  return {
    from(table) {
      assert.equal(table, 'schools');
      const request = { columns: null, after: null, limit: null };
      const builder = {
        select(columns) { request.columns = columns; return builder; },
        order(column, options) { assert.equal(column, 'id'); assert.equal(options.ascending, true); return builder; },
        limit(limit) { request.limit = limit; return builder; },
        gt(column, value) { assert.equal(column, 'id'); request.after = value; return builder; },
        then(resolve, reject) {
          try {
            assert.equal(request.columns, 'id,name,city');
            resolve({ data: rows.filter(row => request.after === null || row.id > request.after)
              .sort((a, b) => a.id.localeCompare(b.id)).slice(0, request.limit)
              .map(({ id, name, city }) => ({ id, name, city })), error: null });
          } catch (error) { reject(error); }
        },
      };
      return builder;
    },
  };
}

async function run() {
  const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT ?? 'grpc://127.0.0.1:2136/local';
  if (!['grpc://127.0.0.1:2136/local', 'grpc://127.0.0.1:2236/local'].includes(endpoint)) throw Error('Disposable loopback YDB required');
  const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
  try {
    await driver.ready();
    const client = query(driver);
    const sql = (strings, ...values) => {
      const statement = client(strings, ...values);
      statement.on('error', () => {});
      return statement;
    };
    sql.begin = client.begin.bind(client);
    const collisions = (await sql`SELECT id FROM fam_schools WHERE id IN
      (${fixtureIds[0]}, ${fixtureIds[1]}, ${fixtureIds[2]}, ${fixtureIds[3]});`)[0];
    if (collisions.length) throw new Error('synthetic school catalog fixture collision; refusing to alter rows');

    const importer = createSchoolCatalogYdbImporter(sql);
    const exported = await exportPublicSchoolCatalog({ client: createSyntheticSource(goodRows), pageSize: 100 });
    assert.equal(exported.ok, true);
    assert.equal(exported.row_count, goodRows.length);
    assert.equal(exported.live_import_authorized, false);
    const mapped = exported.mapping;
    assert.equal(mapped.ok, true);
    assert.deepEqual(await importer.importBatch(mapped), {
      ok: true, code: 'SCHOOL_CATALOG_BATCH_IMPORTED', inserted: 2, unchanged: 0, live_import_authorized: false,
    });
    assert.deepEqual(await importer.importBatch(mapped), {
      ok: true, code: 'SCHOOL_CATALOG_BATCH_IMPORTED', inserted: 0, unchanged: 2, live_import_authorized: false,
    });
    const seals = (await sql`SELECT school_id FROM fam_school_bootstrap_seals
      WHERE school_id IN (${goodRows[0].id}, ${goodRows[1].id}) ORDER BY school_id;`)[0];
    assert.deepEqual(seals.map(row => row.school_id), goodRows.map(row => row.id), 'every imported school is sealed once');
    // Even an operator allowlist cannot reopen first-admin provisioning for
    // an imported school. Exercise the actual write path, not just the seal.
    const repository = createYdbListingsRepository(sql, { initialAdminSchoolIds: goodRows.map(row => row.id) });
    for (const school of goodRows) {
      const result = await repository.bootstrapInitialSchoolAdmin({ issuer: 'https://login.yandex.ru',
        subject: '12345678901234567890', userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        schoolId: school.id, firstName: 'Тест', lastName: 'Проверка' });
      assert.deepEqual(result, { ok: false, code: 'school_bootstrap_sealed' });
      const profiles = (await sql`SELECT user_id FROM fam_user_profiles WHERE school_id = ${school.id} LIMIT 2;`)[0];
      const markers = (await sql`SELECT school_id FROM fam_initial_school_admin_bootstrap WHERE school_id = ${school.id} LIMIT 2;`)[0];
      const audit = (await sql`SELECT event_id FROM fam_school_admin_audit WHERE school_id = ${school.id} LIMIT 2;`)[0];
      assert.equal(profiles.length + markers.length + audit.length, 0, 'denied bootstrap must have no side effects');
    }
    const stored = (await sql`SELECT id, name, city FROM fam_schools
      WHERE id IN (${goodRows[0].id}, ${goodRows[1].id}) ORDER BY id;`)[0];
    assert.deepEqual(stored.map(row => ({ id: row.id, name: row.name, city: row.city ?? null })),
      [...goodRows].sort((a, b) => a.id.localeCompare(b.id)));

    const rollback = await importer.importBatch(mapLegacySchoolCatalog(rollbackRows));
    assert.equal(rollback.code, 'SCHOOL_CATALOG_TARGET_CONFLICT');
    const afterRollback = (await sql`SELECT id FROM fam_schools WHERE id = ${rollbackRows[0].id};`)[0];
    assert.equal(afterRollback.length, 0, 'a row inserted before the conflict must roll back');
    const rollbackSeal = (await sql`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id = ${rollbackRows[0].id};`)[0];
    assert.equal(rollbackSeal.length, 0, 'failed imports must not leave a seal');
    const original = (await sql`SELECT name FROM fam_schools WHERE id = ${goodRows[0].id};`)[0];
    assert.equal(original[0]?.name, goodRows[0].name, 'conflicting data must remain unchanged');
    console.log('SYNTHETIC_SCHOOL_CATALOG_YDB_IMPORT_PASS');
  } finally { await driver.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
