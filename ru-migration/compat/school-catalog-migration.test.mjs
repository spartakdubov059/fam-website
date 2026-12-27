import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapLegacySchoolCatalog } from './school-catalog-migration.mjs';
import { createSchoolCatalogYdbImporter } from './school-catalog-ydb-import.mjs';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const source = () => [
  { id: 'school-z', name: 'Школа Z', city: null },
  { id: 'school-a', name: 'Школа A', city: 'Москва' },
];

test('school catalog mapper, target schema and disposable YDB workflow use the reviewed three-field shape', () => {
  const sourceCatalog = readFileSync(new URL('../VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md', import.meta.url), 'utf8');
  const targetSchema = readFileSync(new URL('../app/backend/schema/52_schools.yql', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml', import.meta.url), 'utf8');
  const ydbRehearsal = readFileSync(new URL('./integration-synthetic-school-catalog-import.mjs', import.meta.url), 'utf8');
  assert.match(sourceCatalog, /public\.schools \|[^\n]*\| id text, name text, city text \|/);
  assert.match(targetSchema, /id Utf8 NOT NULL[\s\S]*name Utf8 NOT NULL[\s\S]*city Utf8\?[\s\S]*PRIMARY KEY \(id\)/);
  assert.match(workflow, /schema\/52_schools\.yql/);
  assert.match(workflow, /integration-synthetic-school-catalog-import\.mjs/);
  assert.match(ydbRehearsal, /exportPublicSchoolCatalog/);
  assert.match(ydbRehearsal, /importer\.importBatch\(mapped\)/);
});

test('school catalog mapper preserves nullable city and returns deterministic order', () => {
  const mapped = mapLegacySchoolCatalog(source());
  assert.equal(mapped.ok, true);
  assert.equal(mapped.live_import_authorized, false);
  assert.deepEqual(mapped.rows, [
    { id: 'school-a', name: 'Школа A', city: 'Москва' },
    { id: 'school-z', name: 'Школа Z', city: null },
  ]);
});

test('school catalog mapper rejects unsafe shape, invalid text, duplicate IDs and oversized input', () => {
  const malformed = [null, {}, [{ id: 'a', name: 'A', city: null, owner: 'unexpected' }],
    [{ id: ' ', name: 'A', city: null }], [{ id: 'a', name: 'A\nB', city: null }],
    [{ id: 'a', name: 'A', city: '' }], [{ id: 'a', name: 'A', city: null }, { id: 'a', name: 'B', city: null }],
    Array.from({ length: 10001 }, () => ({ id: 'a', name: 'A', city: null }))];
  for (const rows of malformed) {
    assert.equal(mapLegacySchoolCatalog(rows).ok, false);
    assert.equal(mapLegacySchoolCatalog(rows).live_import_authorized, false);
  }
});

function fakeDatabase(seed = [], bootstrapped = []) {
  let state = new Map(seed.map(row => [row.id, { ...row }]));
  let seals = new Set();
  const makeSql = () => async (strings, ...values) => {
    const statement = strings.join('?');
    if (statement.includes('FROM fam_initial_school_admin_bootstrap')) return [[...(bootstrapped.includes(values[0]) ? [{ school_id: values[0] }] : [])]];
    if (statement.includes('FROM fam_school_bootstrap_seals')) return [[...(seals.has(values[0]) ? [{ school_id: values[0] }] : [])]];
    if (statement.includes('INSERT INTO fam_school_bootstrap_seals')) { seals.add(values[0]); return [[]]; }
    if (statement.includes('SELECT name, city FROM fam_schools WHERE id = ?')) {
      const row = state.get(values[0]);
      return [[...(row ? [{ name: row.name, city: row.city }] : [])]];
    }
    if (statement.includes('SELECT id, name, city FROM fam_schools ORDER BY id LIMIT 10001')) {
      return [[...state.values()].sort((a, b) => a.id.localeCompare(b.id))];
    }
    if (statement.includes('INSERT INTO fam_schools')) {
      const [id, name, cityIsNull, cityValue] = values;
      if (state.has(id)) throw new Error('duplicate key');
      state.set(id, { id, name, city: cityIsNull ? null : cityValue });
      return [[]];
    }
    throw new Error(`unexpected query: ${statement}`);
  };
  const sql = makeSql();
  sql.begin = async callback => {
    const before = state;
    const previousSeals = seals;
    seals = new Set(seals);
    state = new Map([...state].map(([key, row]) => [key, { ...row }]));
    try { return await callback(makeSql()); } catch (error) { state = before; seals = previousSeals; throw error; }
  };
  return { sql, read: () => [...state.values()], sealed: () => [...seals].sort() };
}

test('YDB importer adds a synthetic catalog, supports exact retry and rolls back conflicts', async () => {
  const mapped = mapLegacySchoolCatalog(source());
  const db = fakeDatabase();
  const importer = createSchoolCatalogYdbImporter(db.sql);
  assert.deepEqual(await importer.importBatch(mapped), {
    ok: true, code: 'SCHOOL_CATALOG_BATCH_IMPORTED', inserted: 2, unchanged: 0, live_import_authorized: false,
  });
  assert.equal((await importer.importBatch(mapped)).unchanged, 2);
  assert.deepEqual(db.sealed(), ['school-a', 'school-z'], 'every imported school is sealed on first import and retry');
  const conflicting = mapLegacySchoolCatalog([{ id: 'school-a', name: 'Изменённое имя', city: 'Москва' }]);
  const result = await importer.importBatch(conflicting);
  assert.equal(result.code, 'SCHOOL_CATALOG_TARGET_CONFLICT');
  assert.equal(db.read().length, 2);
  assert.equal(db.read().find(row => row.id === 'school-a').name, 'Школа A');
});

test('a prior first-admin grant blocks catalog import without leaving schools or seals', async () => {
  const db = fakeDatabase([], ['school-z']);
  const result = await createSchoolCatalogYdbImporter(db.sql).importBatch(mapLegacySchoolCatalog(source()));
  assert.equal(result.code, 'SCHOOL_CATALOG_BOOTSTRAP_CONFLICT');
  assert.deepEqual(db.read(), []);
  assert.deepEqual(db.sealed(), []);
});

test('YDB importer fails closed on empty, forged, and duplicate plans', async () => {
  const importer = createSchoolCatalogYdbImporter(fakeDatabase().sql);
  assert.equal((await importer.importBatch(mapLegacySchoolCatalog([]))).code, 'EMPTY_SCHOOL_CATALOG_IMPORT');
  assert.equal((await importer.importBatch({ ok: true, code: 'SCHOOL_CATALOG_MAPPING_READY', rows: [], live_import_authorized: true })).ok, false);
  const duplicate = { ok: true, code: 'SCHOOL_CATALOG_MAPPING_READY', live_import_authorized: false,
    rows: [{ id: 'a', name: 'A', city: null }, { id: 'a', name: 'A', city: null }] };
  assert.equal((await importer.importBatch(duplicate)).code, 'DUPLICATE_SCHOOL_CATALOG_IMPORT_ROW');
});

test('YDB importer refuses to leave target-only schools outside the reviewed snapshot', async () => {
  const db = fakeDatabase([{ id: 'target-only', name: 'Чужая строка', city: null }]);
  const result = await createSchoolCatalogYdbImporter(db.sql).importBatch(mapLegacySchoolCatalog(source()));
  assert.equal(result.code, 'SCHOOL_CATALOG_TARGET_SET_MISMATCH');
  assert.deepEqual(db.read().map(row => row.id), ['target-only']);
});


test('imported schools reject actual first-admin provisioning even when explicitly allowlisted', async () => {
  const db = fakeDatabase();
  assert.equal((await createSchoolCatalogYdbImporter(db.sql).importBatch(mapLegacySchoolCatalog(source()))).ok, true);
  const repository = createYdbListingsRepository(db.sql, { initialAdminSchoolIds: source().map(row => row.id) });
  for (const school of source()) {
    const result = await repository.bootstrapInitialSchoolAdmin({ issuer: 'https://login.yandex.ru',
      subject: '12345678901234567890', userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      schoolId: school.id, firstName: 'Тест', lastName: 'Проверка' });
    assert.deepEqual(result, { ok: false, code: 'school_bootstrap_sealed' });
  }
});
