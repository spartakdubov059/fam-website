import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditSchoolMedia } from '../audit-school-media.mjs';

test('school audit requires explicit quiescence and closes its isolated driver', async () => {
  let opened = 0, closed = 0;
  const dependencies = {
    driverFactory: () => { opened++; return { ready:async () => {}, close:async () => { closed++; } }; },
    makeStore: () => ({ get:async () => { throw Error('unexpected object'); } }),
    makeQuery: () => ({ begin:async fn => fn(async () => [[]]) }),
  };
  assert.equal((await auditSchoolMedia({}, dependencies)).code, 'SCHOOL_AUDIT_NOT_AUTHORIZED');
  assert.equal(opened, 0);
  const dir = await mkdtemp(join(tmpdir(), 'volna-audit-'));
  try {
    const password = join(dir, 'password');
    await writeFile(password, 'synthetic-password', { mode:0o600 });
    const env = { FAM_RU_SCHOOL_AUDIT_QUIESCED:'1', FAM_RU_MEDIA_STORAGE:'filesystem',
      FAM_RU_MEDIA_ROOT:dir, FAM_RU_DATABASE_URL:'grpcs://db.example.test:2135/local',
      FAM_RU_YDB_STATIC_USER:'synthetic', FAM_RU_YDB_PASSWORD_FILE:password };
    const result = await auditSchoolMedia(env, dependencies);
    assert.equal(result.ok, true);
    assert.equal(result.objects, 0);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    const failed = await auditSchoolMedia(env, { ...dependencies, makeQuery:() => { throw Error(); } });
    assert.equal(failed.ok, false);
    assert.equal(closed, 2);
  } finally { await rm(dir, { recursive:true, force:true }); }
});
