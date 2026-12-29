import { isSequentialRestoreEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_IDEA_FOLDER !== '1'
    || (!['grpc://127.0.0.1:2236/local', 'grpc://127.0.0.1:2222/local'].includes(endpoint)
      && !isSequentialRestoreEndpoint(endpoint)))
  throw Error('Disposable loopback YDB required');
if (endpoint.includes(':2222/')) {
  const identity = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(identity || '')
      || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== identity)
    throw Error('Local staging identity required');
}
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-folder-' + randomUUID(), admin = randomUUID(), owner = randomUUID(), idea = randomUUID();
const rollback = Error('synthetic fixture rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const [id, role] of [[admin, 'school_admin'], [owner, 'student']]) {
        await tx`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active)
          VALUES ('synthetic-folder', ${id}, ${id}, ${school}, ${role}, true);`;
      }
      await tx`INSERT INTO fam_ideas (id, user_id, school_id, text, image_status, ai_status, ai_summary, ai_reason, admin_status, created_at)
        VALUES (${idea}, ${owner}, ${school}, 'Синтетическая идея', 'none', 'approved', '', '', 'done', CurrentUtcTimestamp());`;
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: fn => fn(tx) }));
      assert.deepEqual(await repo.deleteSchoolIdea({ ideaId: idea, actorId: admin, schoolId: school, expectedStatus: 'in_progress' }),
        { ok: false, code: 'idea_status_changed' });
      assert.equal((await tx`SELECT id FROM fam_ideas WHERE id=${idea};`)[0].length, 1);
      const deleted = await repo.deleteSchoolIdea({ ideaId: idea, actorId: admin, schoolId: school, expectedStatus: 'done' });
      assert.equal(deleted.ok, true);
      assert.equal((await tx`SELECT id FROM fam_ideas WHERE id=${idea};`)[0].length, 0);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error.cause !== rollback) throw error; }
  assert.equal((await sql`SELECT id FROM fam_ideas WHERE id=${idea};`)[0].length, 0);
  console.log('SYNTHETIC_IDEA_FOLDER_PASS: changed status refused, matching status deleted, fixture rolled back');
} finally { await driver.close(); }
