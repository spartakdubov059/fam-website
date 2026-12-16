import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacyFavorites} from './favorite-migration.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const foreignSchoolUser='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const listing='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const foreignSchoolListing='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sourceId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const stamp='2026-11-20T10:00:00.123456Z';
const fixture=()=>({profiles:[{user_id:user},{user_id:foreignSchoolUser}],
  listings:[{listing_id:listing},{listing_id:foreignSchoolListing}],
  rows:[{id:sourceId,user_id:user,listing_id:listing,created_at:stamp}]});

test('favorite mapping preserves source UUID and exact timestamp, including cross-school links',()=>{
  const x=fixture();
  const result=mapLegacyFavorites(x.rows,{profiles:x.profiles,listings:x.listings});
  assert.deepEqual(result,{ok:true,code:'FAVORITE_MAPPING_READY',rows:[{
    user_id:user,listing_id:listing,legacy_source_id:sourceId,created_at:stamp,
  }],live_import_authorized:false});
  const crossSchool=mapLegacyFavorites([{...x.rows[0],user_id:foreignSchoolUser,listing_id:foreignSchoolListing}],
    {profiles:x.profiles,listings:x.listings});
  assert.equal(crossSchool.ok,true,'source and RU APIs permit cross-school favorites');
});

for(const [name,mutate,code] of [
  ['null user link',x=>{x.rows[0].user_id=null;},'INVALID_FAVORITE_ROW'],
  ['null listing link',x=>{x.rows[0].listing_id=null;},'INVALID_FAVORITE_ROW'],
  ['unknown user',x=>{x.rows[0].user_id='ffffffff-ffff-4fff-8fff-ffffffffffff';},'FAVORITE_LINK_MISMATCH'],
  ['unknown listing',x=>{x.rows[0].listing_id='ffffffff-ffff-4fff-8fff-ffffffffffff';},'FAVORITE_LINK_MISMATCH'],
  ['invalid date',x=>{x.rows[0].created_at='2026-02-30T10:00:00Z';},'INVALID_FAVORITE_ROW'],
  ['duplicate source ID',x=>{x.rows.push({...x.rows[0],user_id:foreignSchoolUser});},'DUPLICATE_FAVORITE_ID'],
  ['duplicate user/listing pair',x=>{x.rows.push({...x.rows[0],id:'ffffffff-ffff-4fff-8fff-ffffffffffff'});},'DUPLICATE_FAVORITE_LINK'],
])test(`favorite mapper rejects ${name}`,()=>{
  const x=fixture();mutate(x);
  assert.equal(mapLegacyFavorites(x.rows,{profiles:x.profiles,listings:x.listings}).code,code);
});

test('favorite mapping preserves an unknown source timestamp as null',()=>{
  const x=fixture();x.rows[0].created_at=null;
  const result=mapLegacyFavorites(x.rows,{profiles:x.profiles,listings:x.listings});
  assert.equal(result.ok,true);assert.equal(result.rows[0].created_at,null);assert.equal(result.live_import_authorized,false);
});

test('YDB CI tests the in-place nullable migration and preserves an existing favorite',()=>{
  const migration=readFileSync(new URL('../app/backend/schema/42_favorite_nullable_source_timestamp.yql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  const upgrade=readFileSync(new URL('./integration-synthetic-favorite-nullable-migration.mjs',import.meta.url),'utf8');
  assert.match(migration,/ALTER TABLE fam_favorites ALTER COLUMN created_at DROP NOT NULL/);
  const prepare=workflow.indexOf('integration-synthetic-favorite-nullable-migration.mjs prepare');
  const alter=workflow.indexOf('42_favorite_nullable_source_timestamp.yql');
  const verify=workflow.indexOf('integration-synthetic-favorite-nullable-migration.mjs verify');
  assert.ok(prepare>=0&&prepare<alter&&alter<verify,'CI seeds, upgrades, then verifies a synthetic pre-existing row');
  assert.match(upgrade,/pre-upgrade RU-native favorite must exist/);
  assert.match(upgrade,/legacy favorite must retain source ID and unknown timestamp/);
});

test('synthetic YDB import rehearsal covers source export through the target writer',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-favorite-import.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import {exportLegacyFavorites} from './favorite-source-export.mjs'"));
  assert.ok(integration.includes('await exportLegacyFavorites('));
  assert.ok(integration.includes('importer.importBatch(mapped)'));
  assert.ok(workflow.includes('integration-synthetic-favorite-import.mjs'));
});
