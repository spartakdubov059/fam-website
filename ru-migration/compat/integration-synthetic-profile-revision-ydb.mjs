import { isSyntheticReplayEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { profileIdentityRevision } from '../app/backend/services/profile-identity-revision.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_PROFILE_REVISION !== '1' || !isSyntheticReplayEndpoint(endpoint))
  throw Error('Disposable loopback YDB required');
if (endpoint.includes(':2243/')) {
  const identity = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(identity || '')
      || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== identity)
    throw Error('Local staging identity required');
}
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const issuer = 'synthetic-profile-revision', subject = randomUUID(), user = randomUUID();
const original = { first_name: 'Аня', last_name: 'Иванова', class_name: '8А',
  person_type: 'student', staff_position: '', staff_verification_status: 'not_required' };
const rollback = Error('synthetic fixture rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      await tx`INSERT INTO fam_user_profiles
        (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, person_type, staff_position, staff_verification_status)
        VALUES (${issuer}, ${subject}, ${user}, 'synthetic-school', 'student', true, 'Аня', 'Иванова', '8А', 'student', '', 'not_required');`;
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const fields = { ...original, first_name: 'Мария', expected_revision: profileIdentityRevision({ ...original, id: user }) };
      assert.deepEqual(await repo.updateOwnProfileIdentity(issuer, subject, { ...fields, expected_revision: profileIdentityRevision({ ...original, id: randomUUID() }) }), { conflict: true });
      const updated = await repo.updateOwnProfileIdentity(issuer, subject, fields);
      assert.equal(updated.first_name, 'Мария');
      assert.deepEqual(await repo.updateOwnProfileIdentity(issuer, subject, { ...fields, first_name: 'Анна' }), { conflict: true });
      const rows = await tx`SELECT first_name FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${subject};`;
      assert.equal(rows[0][0].first_name, 'Мария');
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error.cause !== rollback) throw error; }
  const remaining = await sql`SELECT user_id FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${subject};`;
  assert.equal(remaining[0].length, 0);
  console.log('SYNTHETIC_PROFILE_REVISION_PASS: stale write rejected, fixture rolled back');
} finally { await driver.close(); }
