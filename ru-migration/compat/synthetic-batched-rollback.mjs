import { createHash } from 'node:crypto';
import { importSyntheticRollbackScope, rollbackSyntheticScope, syntheticRollbackPlanDigest } from './synthetic-linked-rollback.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const rows = result => {
  if (!Array.isArray(result?.[0])) throw Error('invalid_query_result');
  return result[0];
};
const runPattern = /^synthetic-rollback-batch-[a-z0-9-]{8,70}$/;

// Four linked domains only. Preserve dependency order on import and reverse it
// on rollback. Each child has its own existing transactional ownership journal.
function partition(plans, runId, expectedDigest, size) {
  try {
    if (!runPattern.test(runId) || !/^[a-f0-9]{64}$/.test(expectedDigest)
      || hash(plans) !== expectedDigest || !Number.isSafeInteger(size) || size < 1 || size > 100
      || !Array.isArray(plans) || plans.length !== 4
      || plans.some(p => p?.ok !== true || p.live_import_authorized !== false)
      || !['LISTING_MAPPING_READY', 'LISTING_MEDIA_MAPPING_READY'].includes(plans[0].code)
      || plans[1].code !== 'FAVORITE_MAPPING_READY' || plans[2].code !== 'MESSAGE_MAPPING_READY'
      || plans[3].code !== 'NOTIFICATION_READ_MAPPING_READY') return null;
    const groups = [plans[0].listings, plans[1].rows, plans[2].rows, plans[3].rows];
    if (groups.some(g => !Array.isArray(g) || g.length > 10000) || !groups[0].length) return null;
    const school = groups[0][0].school_id;
    if (typeof school !== 'string' || !school.startsWith('synthetic-')
      || groups[0].some(r => r.school_id !== school || r.is_event !== false)
      || groups[2].some(r => r.school_id !== school)
      || groups[3].some(r => typeof r.notification_key !== 'string' || !r.notification_key.startsWith('synthetic-'))) return null;
    const keys = [r => r.id, r => JSON.stringify([r.user_id, r.listing_id]), r => r.id,
      r => JSON.stringify([r.user_id, r.notification_key])];
    if (groups.some((g, i) => new Set(g.map(keys[i])).size !== g.length)) return null;
    if (new Set(groups[1].map(r => r.legacy_source_id)).size !== groups[1].length) return null;
    const listings = new Set(groups[0].map(r => r.id));
    if (groups[1].some(r => !listings.has(r.listing_id))
      || groups[2].some(r => r.listing_id && !listings.has(r.listing_id))) return null;
    const media = plans[0].listing_media ?? [];
    if (!Array.isArray(media) || new Set(media.map(r => r.listing_id)).size !== media.length
      || media.some(r => !listings.has(r.listing_id))) return null;
    const chunks = [];
    for (let group = 0; group < 4; group++) {
      for (let offset = 0; offset < groups[group].length; offset += size) {
        const part = groups[group].slice(offset, offset + size);
        const child = [
          { ...plans[0], listings: group === 0 ? part : [] },
          ...plans.slice(1).map((p, index) => ({ ...p, rows: group === index + 1 ? part : [] })),
        ];
        if (Object.hasOwn(plans[0], 'listing_media'))
          child[0].listing_media = group === 0 ? media.filter(m => part.some(r => r.id === m.listing_id)) : [];
        const childId = 'synthetic-rollback-' + hash([runId, chunks.length]);
        chunks.push({ runId: childId, digest: syntheticRollbackPlanDigest(child), plans: child });
      }
    }
    if (chunks.length > 1000) return null;
    const manifest = { version: 1, size, chunks: chunks.map(c => ({ run_id: c.runId, digest: c.digest })) };
    const users = new Set([
      ...groups[0].map(r => r.user_id), ...groups[1].map(r => r.user_id),
      ...groups[2].flatMap(r => [r.sender_id, r.receiver_id].filter(Boolean)), ...groups[3].map(r => r.user_id),
    ]);
    return { chunks, manifest, school, users };
  } catch { return null; }
}

const seal = (runId, digest, manifest) => hash([runId, digest, manifest]);
async function readParent(tx, runId, digest, manifest) {
  const found = rows(await tx`SELECT plan_digest,ownership_json,ownership_digest,state
    FROM fam_synthetic_rollback_journal WHERE run_id=${runId} LIMIT 2;`);
  if (found.length !== 1) return null;
  const row = found[0];
  if (row.plan_digest !== digest || row.ownership_json !== JSON.stringify(manifest)
    || row.ownership_digest !== seal(runId, digest, manifest)) return null;
  return row.state;
}
function guardedSql(sql, runId, digest, manifest, index) {
  const guarded = (...args) => sql(...args);
  guarded.begin = callback => sql.begin(async tx => {
    const state = await readParent(tx, runId, digest, manifest);
    if (state !== `batch_importing_${index}`) throw Error('batch_not_importing');
    const result = await callback(tx);
    if (result?.code === 'SYNTHETIC_ROLLBACK_SCOPE_IMPORTED') {
      await tx`UPDATE fam_synthetic_rollback_journal SET state=${'batch_importing_' + (index + 1)} WHERE run_id=${runId};`;
    }
    return result;
  });
  return guarded;
}

export async function importSyntheticRollbackBatches({ sql, runId, plans, expectedDigest, batchSize = 50,
  afterScope = async () => {} } = {}) {
  try { plans = structuredClone(plans); } catch { return fail('INVALID_BATCH_SCOPE'); }
  const plan = partition(plans, runId, expectedDigest, batchSize);
  if (!plan || typeof sql?.begin !== 'function' || typeof afterScope !== 'function') return fail('INVALID_BATCH_SCOPE');
  const { chunks, manifest, school, users } = plan;
  try {
    const initialized = await sql.begin(async tx => {
      const existing = rows(await tx`SELECT run_id FROM fam_synthetic_rollback_journal WHERE run_id=${runId} LIMIT 2;`);
      // Recheck school scope on resume as well as on the first attempt.
      for (const user of users) {
        const profile = rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id=${user} LIMIT 2;`);
        if (profile.length !== 1 || profile[0].school_id !== school) return false;
      }
      if (existing.length) {
        const state = await readParent(tx, runId, expectedDigest, manifest);
        return typeof state === 'string' && /^batch_importing_\d+$/.test(state);
      }
      await tx`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
        VALUES (${runId},${expectedDigest},${JSON.stringify(manifest)},${seal(runId, expectedDigest, manifest)},'batch_importing_0');`;
      return true;
    });
    if (!initialized) return fail('BATCH_JOURNAL_OR_SCOPE_MISMATCH');
    for (const [index, chunk] of chunks.entries()) {
      const progress = await sql.begin(tx => readParent(tx, runId, expectedDigest, manifest));
      const match = typeof progress === 'string' && /^batch_importing_(\d+)$/.exec(progress);
      if (!match || Number(match[1]) > chunks.length) return fail('BATCH_JOURNAL_OR_SCOPE_MISMATCH');
      const args = { sql: guardedSql(sql, runId, expectedDigest, manifest, index), runId: chunk.runId,
        plans: chunk.plans, expectedDigest: chunk.digest };
      if (index < Number(match[1])) {
        const verified = await rollbackSyntheticScope({ ...args, sql, verifyOnly: true });
        if (verified.code !== 'SYNTHETIC_SCOPE_VERIFIED') return { ...fail('BATCH_TARGET_CHANGED'), index };
        continue;
      }
      if (index !== Number(match[1])) return fail('BATCH_JOURNAL_OR_SCOPE_MISMATCH');
      const imported = await importSyntheticRollbackScope(args);
      if (imported.code === 'ROLLBACK_RUN_ALREADY_EXISTS') {
        const verified = await rollbackSyntheticScope({ ...args, sql, verifyOnly: true });
        if (verified.code !== 'SYNTHETIC_SCOPE_VERIFIED') return { ...fail('BATCH_TARGET_CHANGED'), index };
      } else if (!imported.ok) return { ...fail('BATCH_IMPORT_STOPPED'), index };
      await afterScope(index);
    }
    return { ok: true, code: 'SYNTHETIC_BATCHES_IMPORTED', chunks: chunks.length, live_cutover_authorized: false };
  } catch { return fail('BATCH_IMPORT_INTERRUPTED'); }
}

export async function rollbackSyntheticBatches({ sql, runId, plans, expectedDigest, batchSize = 50,
  afterScope = async () => {} } = {}) {
  try { plans = structuredClone(plans); } catch { return fail('INVALID_BATCH_SCOPE'); }
  const plan = partition(plans, runId, expectedDigest, batchSize);
  if (!plan || typeof sql?.begin !== 'function' || typeof afterScope !== 'function') return fail('INVALID_BATCH_SCOPE');
  const { chunks, manifest } = plan;
  try {
    const state = await sql.begin(async tx => {
      const current = await readParent(tx, runId, expectedDigest, manifest);
      const match = typeof current === 'string' && /^batch_importing_(\d+)$/.exec(current);
      if (match && Number(match[1]) <= chunks.length) {
        const next = 'batch_rolling_back_' + match[1];
        await tx`UPDATE fam_synthetic_rollback_journal SET state=${next} WHERE run_id=${runId};`;
        return next;
      }
      return current;
    });
    if (state === 'batch_rolled_back') return { ok: true, code: 'SYNTHETIC_BATCHES_ALREADY_ROLLED_BACK', live_cutover_authorized: false };
    const rolling = typeof state === 'string' && /^batch_rolling_back_(\d+)$/.exec(state);
    if (!rolling || Number(rolling[1]) > chunks.length) return fail('BATCH_JOURNAL_OR_SCOPE_MISMATCH');
    for (let index = chunks.length - 1; index >= 0; index--) {
      const chunk = chunks[index];
      const journal = rows(await sql`SELECT plan_digest,state FROM fam_synthetic_rollback_journal WHERE run_id=${chunk.runId} LIMIT 2;`);
      if (!journal.length) {
        if (index < Number(rolling[1])) return { ...fail('BATCH_CHILD_JOURNAL_MISSING'), index };
        continue; // This child never committed.
      }
      if (index >= Number(rolling[1])) return { ...fail('BATCH_CHILD_JOURNAL_UNEXPECTED'), index };
      if (journal.length !== 1 || journal[0].plan_digest !== chunk.digest) return { ...fail('BATCH_JOURNAL_OR_SCOPE_MISMATCH'), index };
      const result = await rollbackSyntheticScope({ sql, runId: chunk.runId, plans: chunk.plans, expectedDigest: chunk.digest });
      if (!result.ok) return { ...fail(result.code), index };
      await afterScope(index);
    }
    await sql.begin(async tx => {
      if (await readParent(tx, runId, expectedDigest, manifest) !== state) throw Error('batch_state_changed');
      await tx`UPDATE fam_synthetic_rollback_journal SET state='batch_rolled_back' WHERE run_id=${runId};`;
    });
    return { ok: true, code: 'SYNTHETIC_BATCHES_ROLLED_BACK', live_cutover_authorized: false };
  } catch { return fail('BATCH_ROLLBACK_INTERRUPTED'); }
}
