import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { ydbPort, verifyStagingInstance } from './staging-config.mjs';
import { createYdbListingsRepository } from '../../app/backend/repositories/ydb-listings.mjs';

// Only the verified loopback synthetic instance. Even successful writes roll back.
await verifyStagingInstance();
const driver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const sql = query(driver);
  const fingerprint = randomBytes(32).toString('hex');
  const signal = { schoolId: 'synthetic-staging-school', fingerprint, sourceKind: 'message',
    category: 'threat_or_intimidation', severity: 'high',
    actorId: '11111111-1111-4111-8111-111111111111',
    targetId: '22222222-2222-4222-8222-222222222222', sourceOrigin: 'messages' };
  const repo = createYdbListingsRepository(sql);
  assert.equal(await repo.recordSafetySignal({ ...signal, schoolId: 'other-synthetic-school' }), false);
  assert.equal(await repo.recordSafetySignal({ ...signal, targetId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }), false);
  for (const candidate of [signal, { ...signal, targetId: null, evidenceExcerpt: 'Синтетический текст' }]) {
    let result, stored;
    const wrapped = (...args) => sql(...args);
    wrapped.begin = callback => sql.begin(async tx => {
      result = await callback(tx);
      const rows = await tx`SELECT target_id, evidence_excerpt FROM fam_safety_incidents
        WHERE school_id = ${signal.schoolId} AND pair_fingerprint = ${fingerprint} LIMIT 1;`;
      stored = rows[0][0];
      throw new Error('synthetic rollback');
    });
    try { await createYdbListingsRepository(wrapped).recordSafetySignal(candidate); assert.fail('rollback expected'); }
    catch (error) { if (!stored) throw error; }
    assert.equal(result, true);
    assert.equal(stored.target_id ?? null, candidate.targetId);
    assert.equal(stored.evidence_excerpt ?? null, candidate.evidenceExcerpt ?? null);
  }
  const remaining = await sql`SELECT incident_id FROM fam_safety_incidents
    WHERE school_id = ${signal.schoolId} AND pair_fingerprint = ${fingerprint} LIMIT 1;`;
  assert.equal(remaining[0].length, 0);
  let quotaChecked = false;
  await assert.rejects(sql.begin(async tx => {
    await tx`UPSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
      VALUES (${signal.actorId}, 'safety_signal', CurrentUtcTimestamp(), Unwrap(CAST(20 AS Uint32))); `;
    const shared = (...args) => tx(...args);
    shared.begin = callback => callback(tx);
    await assert.rejects(createYdbListingsRepository(shared).recordSafetySignal(signal),
      error => error.code === 'rate_limited');
    quotaChecked = true;
    throw new Error('synthetic quota rollback');
  }));
  assert.equal(quotaChecked, true);
  console.log('LOCAL_SAFETY_SCOPE_PASS: school scope, nullable values, quota and rollback verified');
} finally { await driver.close(); }
