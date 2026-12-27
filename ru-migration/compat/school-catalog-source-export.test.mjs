import test from 'node:test';
import assert from 'node:assert/strict';
import { exportPublicSchoolCatalog, exportLegacySchoolCatalog } from './school-catalog-source-export.mjs';

function clientFor(seed, { mutateAfterReads = Infinity, onReadError = false } = {}) {
  const state = seed.map(row => ({ ...row }));
  const queries = [];
  let reads = 0;
  return {
    queries,
    client: {
      from(table) {
        const request = { table, columns: null, after: null, limit: null };
        const builder = {
          select(columns) { request.columns = columns; return builder; },
          order(column, options) { request.order = [column, options]; return builder; },
          limit(value) { request.limit = value; return builder; },
          gt(column, value) { request.gt = [column, value]; request.after = value; return builder; },
          then(resolve, reject) {
            reads++;
            queries.push({ ...request });
            if (reads > mutateAfterReads && state[0]) state[0].name = 'Изменённое название';
            const data = state.filter(row => request.after === null || row.id > request.after)
              .sort((a, b) => a.id.localeCompare(b.id)).slice(0, request.limit)
              .map(({ id, name, city }) => ({ id, name, city }));
            return Promise.resolve({ data, error: onReadError ? { message: 'private source error' } : null }).then(resolve, reject);
          },
        };
        return builder;
      },
    },
  };
}

const fixture = () => [
  { id: 'gymnasium_4', name: 'Гимназия № 4', city: null, private_note: 'never selected' },
  { id: 'lyceum_3', name: 'Лицей № 3', city: 'Москва' },
  { id: 'school_5', name: 'Школа № 5', city: 'Казань' },
];

test('public school export uses a narrow projection, bounded keyset pages, and two matching snapshots', async () => {
  const source = clientFor(fixture());
  const result = await exportPublicSchoolCatalog({ client: source.client, pageSize: 100, maxRows: 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'SCHOOL_CATALOG_SOURCE_EXPORTED');
  assert.equal(result.source_table, 'public.schools');
  assert.equal(result.row_count, 3);
  assert.match(result.source_digest, /^[a-f0-9]{64}$/);
  assert.equal(result.live_import_authorized, false);
  assert.equal(result.mapping.code, 'SCHOOL_CATALOG_MAPPING_READY');
  assert.equal(result.mapping.live_import_authorized, false);
  assert.deepEqual(result.mapping.rows.map(row => row.id), ['gymnasium_4', 'lyceum_3', 'school_5']);
  assert.equal(Object.hasOwn(result.mapping.rows[0], 'private_note'), false);
  assert.equal(source.queries.length, 2);
  assert.ok(source.queries.every(query => query.table === 'schools' && query.columns === 'id,name,city'
    && query.order[0] === 'id' && query.order[1].ascending === true && query.limit === 100));
  assert.deepEqual(source.queries.map(query => query.after), [null, null]);
});

test('public school export advances with a bounded keyset cursor and caps total requests', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `school_${String(index).padStart(3, '0')}`,
    name: `Школа ${String(index).padStart(3, '0')}`,
    city: null,
  }));
  const source = clientFor(rows);
  const result = await exportPublicSchoolCatalog({ client: source.client, pageSize: 100, maxRows: 200 });
  assert.equal(result.ok, true);
  assert.equal(result.row_count, 101);
  assert.equal(source.queries.length, 4);
  assert.deepEqual(source.queries.map(query => query.after), [null, 'school_099', null, 'school_099']);
});

test('public school export fails closed when the source changes between snapshots', async () => {
  const source = clientFor(fixture(), { mutateAfterReads: 1 });
  assert.equal((await exportPublicSchoolCatalog({ client: source.client })).code,
    'SCHOOL_CATALOG_CHANGED_DURING_EXPORT');
});

test('public school export refuses empty, malformed, oversized, and failed reads without leaking source errors', async () => {
  const empty = clientFor([]);
  assert.equal((await exportPublicSchoolCatalog({ client: empty.client })).code, 'EMPTY_SCHOOL_CATALOG_SOURCE');

  const malformed = clientFor([{ id: 'school_1', name: 'Школа', city: '', extra: true }]);
  assert.equal((await exportPublicSchoolCatalog({ client: malformed.client })).code, 'INVALID_SCHOOL_CATALOG_ROW');

  const oversized = clientFor(fixture());
  assert.equal((await exportPublicSchoolCatalog({ client: oversized.client, maxRows: 2 })).code,
    'SCHOOL_CATALOG_SOURCE_TOO_LARGE');

  const failed = clientFor(fixture(), { onReadError: true });
  const result = await exportPublicSchoolCatalog({ client: failed.client });
  assert.equal(result.code, 'SCHOOL_CATALOG_SOURCE_READ_FAILED');
  assert.doesNotMatch(JSON.stringify(result), /private source error/);
});

test('PostgreSQL adapter reads one read-only snapshot and releases the connection', async () => {
  const calls=[];
  let released=false;
  const pool={async connect(){return {
    async query(sql,params){
      calls.push([sql,params]);
      if(sql.startsWith('SELECT'))return {rows:params[0]===null?[{id:'school-a',name:'School A',city:null}]:[]};
      return {rows:[]};
    },
    release(){released=true;},
  };}};
  const result=await exportLegacySchoolCatalog({pool});
  assert.equal(result.ok,true);
  assert.equal(result.mapping.rows[0].id,'school-a');
  assert.equal(calls[0][0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(calls[1][0],'SET LOCAL row_security = off');
  assert.equal(calls.at(-1)[0],'COMMIT');
  assert.equal(released,true);
});

test('PostgreSQL adapter rolls back a failed transaction without exposing source errors', async () => {
  const calls=[];
  let released=false;
  const result=await exportLegacySchoolCatalog({pool:{async connect(){return {
    async query(sql){calls.push(sql);if(sql==='COMMIT')throw Error('private source error');return {rows:[{id:'school-a',name:'School A',city:null}]};},
    release(){released=true;},
  };}}});
  assert.equal(result.code,'SCHOOL_CATALOG_SOURCE_READ_FAILED');
  assert.equal(calls.at(-1),'ROLLBACK');
  assert.equal(released,true);
  assert.doesNotMatch(JSON.stringify(result),/private source error/);
});
