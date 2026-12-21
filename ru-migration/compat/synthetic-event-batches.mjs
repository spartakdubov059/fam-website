import { createHash } from 'node:crypto';
import { validateEventRegistrationImportPlan } from './event-registration-ydb-import.mjs';
import { importSyntheticEventRegistrations, rollbackSyntheticEventRegistrations,
  syntheticEventRollbackDigest } from './synthetic-event-registration-rollback.mjs';
import { importSyntheticLargeEvent, rollbackSyntheticLargeEvent } from './synthetic-large-event.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const rows = result => {
  if (!Array.isArray(result?.[0])) throw Error('invalid_query_result');
  return result[0];
};

// Keep active registrations and occupancy together. Long inactive histories
// can be split by repeating the active rows in each guarded transaction.
function partition(runId, registration, occupancy, expectedDigest, batchSize) {
  try {
    if (!/^synthetic-rollback-events-[a-z0-9-]{8,70}$/.test(runId)
      || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500
      || syntheticEventRollbackDigest(registration, occupancy) !== expectedDigest
      || !validateEventRegistrationImportPlan(registration, occupancy).ok
      || registration.rows.some(r => !r.school_id.startsWith('synthetic-'))) return null;
    const groups = new Map();
    const group = id => {
      if (!groups.has(id)) groups.set(id, { registrations: [], occupancy: [] });
      return groups.get(id);
    };
    for (const row of registration.rows) group(row.event_id).registrations.push(row);
    for (const row of occupancy.rows) group(row.event_id).occupancy.push(row);
    const expanded=[];
    for (const [id,g] of [...groups].sort(([a],[b]) => a.localeCompare(b))) {
      if(g.registrations.length<=500){expanded.push([id,g]);continue;}
      const active=g.registrations.filter(r=>r.status==='pending'||r.status==='confirmed');
      const history=g.registrations.filter(r=>r.status==='cancelled'||r.status==='rejected');
      // Replaying the same active rows keeps the counter constant in each scope.
      if(active.length>500){expanded.push([id,{...g,large:true}]);continue;}
      const size=Math.max(500-active.length,100);
      for(let offset=0;offset<history.length;offset+=size)
        expanded.push([id,{registrations:[...active,...history.slice(offset,offset+size)],occupancy:g.occupancy}]);
    }
    const pieces = [];
    let current = null, weight = 0;
    for (const [, g] of expanded) {
      if(g.large){pieces.push(g);current=null;weight=0;continue;}
      const cost = Math.max(1, g.registrations.length);
      if (!current || (weight && weight + cost > batchSize)) {
        current = { registrations: [], occupancy: [] }; pieces.push(current); weight = 0;
      }
      current.registrations.push(...g.registrations); current.occupancy.push(...g.occupancy); weight += cost;
    }
    if (!pieces.length || pieces.length > 1000) return null;
    const chunks = pieces.map((piece, index) => {
      const r = { ...registration, rows: piece.registrations }, o = { ...occupancy, rows: piece.occupancy };
      return { large:!!piece.large, runId: (piece.large?'synthetic-rollback-events-':'synthetic-event-rollback-') + hash([runId, index]), registration: r, occupancy: o,
        expectedDigest: syntheticEventRollbackDigest(r, o) };
    });
    const manifest = { version: 1, batch_size: batchSize,
      chunks: chunks.map(c => ({ run_id: c.runId, digest: c.expectedDigest })) };
    return { chunks, manifest, eventIds: [...groups.keys()] };
  } catch { return null; }
}

const proof = (runId, digest, manifest) => hash([runId, digest, manifest]);
async function parentState(tx, runId, digest, manifest) {
  const found = rows(await tx`SELECT plan_digest,ownership_json,ownership_digest,state
    FROM fam_synthetic_rollback_journal WHERE run_id=${runId} LIMIT 2;`);
  if (found.length !== 1 || found[0].plan_digest !== digest || found[0].ownership_json !== JSON.stringify(manifest)
    || found[0].ownership_digest !== proof(runId, digest, manifest)) return null;
  return found[0].state;
}
function guarded(sql, runId, digest, manifest) {
  const client = (...args) => sql(...args);
  client.begin = callback => sql.begin(async tx => {
    if (await parentState(tx, runId, digest, manifest) !== 'batch_importing') throw Error('batch_not_importing');
    return callback(tx);
  });
  return client;
}
function prepare(options) {
  const { runId, expectedDigest, batchSize = 100 } = options;
  return partition(runId, options.registration, options.occupancy, expectedDigest, batchSize);
}

export async function importSyntheticEventBatches(options = {}) {
  const { sql, runId, expectedDigest, afterScope = async () => {}, afterLargeBatch = async () => {} } = options;
  let plan;
  try { plan = prepare(structuredClone({ ...options, sql: undefined, afterScope: undefined, afterLargeBatch: undefined })); }
  catch { return fail('INVALID_EVENT_BATCH_SCOPE'); }
  if (!plan || typeof sql?.begin !== 'function' || typeof afterScope !== 'function' || typeof afterLargeBatch !== 'function') return fail('INVALID_EVENT_BATCH_SCOPE');
  const { chunks, manifest, eventIds } = plan;
  try {
    const initialized = await sql.begin(async tx => {
      for (const id of eventIds) {
        const event = rows(await tx`SELECT school_id,is_event FROM fam_listings WHERE id=${id} LIMIT 2;`);
        if (event.length !== 1 || event[0].is_event !== true || !event[0].school_id.startsWith('synthetic-')) return false;
      }
      const existing = rows(await tx`SELECT run_id FROM fam_synthetic_rollback_journal WHERE run_id=${runId} LIMIT 2;`);
      if (existing.length) return await parentState(tx, runId, expectedDigest, manifest) === 'batch_importing';
      await tx`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
        VALUES (${runId},${expectedDigest},${JSON.stringify(manifest)},${proof(runId, expectedDigest, manifest)},'batch_importing');`;
      return true;
    });
    if (!initialized) return fail('EVENT_BATCH_JOURNAL_OR_SCOPE_MISMATCH');
    for (const [index, chunk] of chunks.entries()) {
      if(chunk.large){
        const result=await importSyntheticLargeEvent({sql:guarded(sql,runId,expectedDigest,manifest),runId:chunk.runId,
          registration:chunk.registration,occupancy:chunk.occupancy,expectedDigest:chunk.expectedDigest,
          batchSize:Math.min(options.batchSize??100,100),afterBatch:i=>afterLargeBatch(index,i)});
        if(!result.ok)return {...fail(result.code),index};
        await afterScope(index);continue;
      }
      const result = await importSyntheticEventRegistrations({ ...chunk, sql: guarded(sql, runId, expectedDigest, manifest) });
      if (result.code === 'EVENT_ROLLBACK_RUN_EXISTS') {
        const verified = await rollbackSyntheticEventRegistrations({ ...chunk, sql, verifyOnly: true });
        if (verified.code !== 'SYNTHETIC_EVENT_SCOPE_VERIFIED') return { ...fail('EVENT_BATCH_TARGET_CHANGED'), index };
      } else if (!result.ok) return { ...fail('EVENT_BATCH_IMPORT_STOPPED'), index };
      await afterScope(index);
    }
    return { ok: true, code: 'SYNTHETIC_EVENT_BATCHES_IMPORTED', chunks: chunks.length, live_cutover_authorized: false };
  } catch { return fail('EVENT_BATCH_IMPORT_INTERRUPTED'); }
}

export async function rollbackSyntheticEventBatches(options = {}) {
  const { sql, runId, expectedDigest, afterScope = async () => {}, afterLargeBatch = async () => {} } = options;
  let plan;
  try { plan = prepare(structuredClone({ ...options, sql: undefined, afterScope: undefined, afterLargeBatch: undefined })); }
  catch { return fail('INVALID_EVENT_BATCH_SCOPE'); }
  if (!plan || typeof sql?.begin !== 'function' || typeof afterScope !== 'function' || typeof afterLargeBatch !== 'function')
    return fail('INVALID_EVENT_BATCH_SCOPE');
  const { chunks, manifest } = plan;
  try {
    const state = await sql.begin(async tx => {
      const current = await parentState(tx, runId, expectedDigest, manifest);
      if (current === 'batch_importing') {
        await tx`UPDATE fam_synthetic_rollback_journal SET state='batch_rolling_back' WHERE run_id=${runId};`;
        return 'batch_rolling_back';
      }
      return current;
    });
    if (state === 'batch_rolled_back') return { ok: true, code: 'SYNTHETIC_EVENT_BATCHES_ALREADY_ROLLED_BACK', live_cutover_authorized: false };
    if (state !== 'batch_rolling_back') return fail('EVENT_BATCH_JOURNAL_OR_SCOPE_MISMATCH');
    for (let index = chunks.length - 1; index >= 0; index--) {
      const chunk = chunks[index];
      const journal = rows(await sql`SELECT plan_digest FROM fam_synthetic_rollback_journal WHERE run_id=${chunk.runId} LIMIT 2;`);
      if (!journal.length) continue;
      if (journal.length !== 1 || journal[0].plan_digest !== chunk.expectedDigest)
        return { ...fail('EVENT_BATCH_JOURNAL_OR_SCOPE_MISMATCH'), index };
      const result = chunk.large
        ? await rollbackSyntheticLargeEvent({...chunk,sql,batchSize:Math.min(options.batchSize??100,100),afterBatch:i=>afterLargeBatch(index,i)})
        : await rollbackSyntheticEventRegistrations({ ...chunk, sql });
      if (!result.ok) return { ...fail(result.code), index };
      await afterScope(index);
    }
    await sql.begin(async tx => {
      if (await parentState(tx, runId, expectedDigest, manifest) !== 'batch_rolling_back') throw Error('batch_state_changed');
      await tx`UPDATE fam_synthetic_rollback_journal SET state='batch_rolled_back' WHERE run_id=${runId};`;
    });
    return { ok: true, code: 'SYNTHETIC_EVENT_BATCHES_ROLLED_BACK', live_cutover_authorized: false };
  } catch { return fail('EVENT_BATCH_ROLLBACK_INTERRUPTED'); }
}
