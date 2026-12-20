import { createHash } from 'node:crypto';
import { validateEventRegistrationImportPlan, toYdbEventRegistrationTimestamp } from './event-registration-ydb-import.mjs';
import { syntheticEventRollbackDigest } from './synthetic-event-registration-rollback.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const rows = result => {
  if (!Array.isArray(result?.[0])) throw Error('invalid_query_result');
  return result[0];
};
const seal = (id, digest, snapshot) => hash([id, digest, snapshot]);

function prepare({ runId, registration, occupancy, expectedDigest, batchSize = 100 }) {
  try {
    if (!/^synthetic-rollback-events-[a-z0-9-]{8,70}$/.test(runId)
      || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100
      || syntheticEventRollbackDigest(registration, occupancy) !== expectedDigest
      || !validateEventRegistrationImportPlan(registration, occupancy).ok
      || !registration.rows.length || occupancy.rows.length !== 1) return null;
    const eventId = occupancy.rows[0].event_id;
    const school = registration.rows[0].school_id;
    if (!school.startsWith('synthetic-') || registration.rows.some(r => r.event_id !== eventId || r.school_id !== school))
      return null;
    const ordered = [...registration.rows].sort((a,b) => a.legacy_source_id.localeCompare(b.legacy_source_id));
    const chunks = [];
    for (let i=0; i<ordered.length; i+=batchSize) chunks.push(ordered.slice(i,i+batchSize));
    const counts = [0];
    for (const chunk of chunks) counts.push(counts.at(-1) + chunk.filter(r => ['pending','confirmed'].includes(r.status)).length);
    return { eventId, school, chunks, counts, batchSize, total: ordered.length };
  } catch { return null; }
}

async function counter(tx, eventId) {
  const found = rows(await tx`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId} LIMIT 2;`);
  if (found.length > 1) throw Error('ambiguous_counter');
  return found.length ? Number(found[0].taken) : null;
}
async function countActive(tx, eventId) {
  const found = rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations
    WHERE event_id=${eventId} AND status IN ('pending','confirmed');`);
  if (found.length !== 1) throw Error('invalid_count');
  const count = Number(found[0].total);
  if (!Number.isSafeInteger(count) || count < 0) throw Error('invalid_count');
  return count;
}
async function writeCounter(tx, eventId, count) {
  if (count === null) await tx`DELETE FROM fam_event_occupancy WHERE event_id=${eventId};`;
  else await tx`UPSERT INTO fam_event_occupancy (event_id,taken)
    VALUES (${eventId},Unwrap(CAST(${count} AS Uint32))); `;
}
async function exactRow(tx, row) {
  const stamp = row.created_at === null ? null : toYdbEventRegistrationTimestamp(row.created_at);
  const found = stamp === null
    ? rows(await tx`SELECT school_id=${row.school_id} AS school_ok,status=${row.status} AS status_ok,
      legacy_source_id=${row.legacy_source_id} AS source_ok,created_at IS NULL AS time_ok
      FROM fam_event_registrations WHERE event_id=${row.event_id} AND user_id=${row.user_id} LIMIT 2;`)
    : rows(await tx`SELECT school_id=${row.school_id} AS school_ok,status=${row.status} AS status_ok,
      legacy_source_id=${row.legacy_source_id} AS source_ok,created_at=CAST(${stamp} AS Timestamp?) AS time_ok
      FROM fam_event_registrations WHERE event_id=${row.event_id} AND user_id=${row.user_id} LIMIT 2;`);
  return found.length === 1 && Object.values(found[0]).every(v => v === true);
}
async function readJournal(tx, id, digest, plan) {
  const found = rows(await tx`SELECT plan_digest,ownership_json,ownership_digest,state
    FROM fam_synthetic_rollback_journal WHERE run_id=${id} LIMIT 2;`);
  if (found.length !== 1 || found[0].plan_digest !== digest) return null;
  let s;
  try { s = JSON.parse(found[0].ownership_json); } catch { return null; }
  if (s.version !== 1 || s.event_id !== plan.eventId || s.batch_size !== plan.batchSize
    || typeof s.owner_id !== 'string' || !['open','request'].includes(s.event_type)
    || ![null,0].includes(s.initial_occupancy) || !Number.isSafeInteger(s.next)
    || s.next < 0 || s.next > plan.chunks.length || seal(id,digest,s) !== found[0].ownership_digest
    || !['batch_importing','batch_rolling_back','batch_rolled_back'].includes(found[0].state)) return null;
  return { snapshot: s, state: found[0].state };
}
async function ensureEvent(tx, plan, snapshot) {
  const found = rows(await tx`SELECT user_id,school_id,is_event,event_type FROM fam_listings
    WHERE id=${plan.eventId} LIMIT 2;`);
  if (found.length !== 1 || found[0].school_id !== plan.school || found[0].is_event !== true
    || found[0].user_id !== snapshot.owner_id || found[0].event_type !== snapshot.event_type)
    throw Error('event_changed');
  return found[0];
}
async function updateJournal(tx, id, digest, snapshot, state) {
  await tx`UPDATE fam_synthetic_rollback_journal SET ownership_json=${JSON.stringify(snapshot)},
    ownership_digest=${seal(id,digest,snapshot)},state=${state} WHERE run_id=${id};`;
}
async function verifyPrefix(tx, plan, next) {
  const expected = plan.counts[next];
  if (await countActive(tx,plan.eventId) !== expected || await counter(tx,plan.eventId) !== expected) return false;
  const total = rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations WHERE event_id=${plan.eventId};`);
  const expectedRows = plan.chunks.slice(0,next).reduce((n,c)=>n+c.length,0);
  return total.length === 1 && Number(total[0].total) === expectedRows;
}
async function verifyRows(tx, chunk) {
  for (const row of chunk) if (!await exactRow(tx,row)) return false;
  return true;
}

// Synthetic-only path for large open/request events. The initial target must be
// empty, so rollback can remove exactly the rows owned by this journal.
export async function importSyntheticLargeEvent(options = {}) {
  const { sql, runId, expectedDigest, afterBatch = async () => {} } = options;
  let plan;
  try { plan = prepare(structuredClone({ ...options, sql: undefined, afterBatch: undefined })); }
  catch { return fail('INVALID_LARGE_EVENT_SCOPE'); }
  if (!plan || typeof sql?.begin !== 'function' || typeof afterBatch !== 'function') return fail('INVALID_LARGE_EVENT_SCOPE');
  try {
    const initial = await sql.begin(async tx => {
      const existing = rows(await tx`SELECT run_id FROM fam_synthetic_rollback_journal WHERE run_id=${runId} LIMIT 2;`);
      if (existing.length) return readJournal(tx,runId,expectedDigest,plan);
      const event = rows(await tx`SELECT user_id,school_id,is_event,event_type,max_seats FROM fam_listings
        WHERE id=${plan.eventId} LIMIT 2;`);
      if (event.length !== 1 || event[0].is_event !== true || event[0].school_id !== plan.school
        || !['open','request'].includes(event[0].event_type)) return null;
      const total = rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations WHERE event_id=${plan.eventId};`);
      const before = await counter(tx,plan.eventId);
      if (total.length !== 1 || Number(total[0].total) !== 0 || ![null,0].includes(before)) return null;
      const snapshot = { version:1,event_id:plan.eventId,batch_size:plan.batchSize,initial_occupancy:before,
        owner_id:event[0].user_id,event_type:event[0].event_type,next:0 };
      await tx`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
        VALUES (${runId},${expectedDigest},${JSON.stringify(snapshot)},${seal(runId,expectedDigest,snapshot)},'batch_importing');`;
      return { snapshot, state:'batch_importing' };
    });
    if (!initial || initial.state !== 'batch_importing') return fail('LARGE_EVENT_SCOPE_OR_JOURNAL_MISMATCH');
    // Verify every previously committed row before resuming.
    for (let i=0;i<initial.snapshot.next;i++)
      if (!await sql.begin(tx => verifyRows(tx,plan.chunks[i]))) return fail('LARGE_EVENT_TARGET_CHANGED');
    for (;;) {
      const result = await sql.begin(async tx => {
        const journal = await readJournal(tx,runId,expectedDigest,plan);
        if (!journal || journal.state !== 'batch_importing') throw Error('journal_changed');
        const s = journal.snapshot, i = s.next;
        const event = await ensureEvent(tx,plan,s);
        // An empty event may have no counter until the first batch commits.
        if (i === 0) {
          const total = rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations WHERE event_id=${plan.eventId};`);
          if (Number(total[0]?.total) !== 0 || await counter(tx,plan.eventId) !== s.initial_occupancy) throw Error('target_changed');
        } else if (!await verifyPrefix(tx,plan,i)) throw Error('target_changed');
        if (i === plan.chunks.length) return -1;
        for (const row of plan.chunks[i]) {
          if (row.user_id === event.user_id || (row.status === 'pending' && event.event_type !== 'request')
            || (row.status === 'confirmed' && event.event_type === 'request')) throw Error('invalid_registration');
          const user = rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id=${row.user_id} LIMIT 2;`);
          const source = rows(await tx`SELECT event_id,user_id FROM fam_event_registrations
            WHERE legacy_source_id=${row.legacy_source_id} LIMIT 2;`);
          if (user.length !== 1 || user[0].school_id !== plan.school || source.length) throw Error('registration_conflict');
          if (row.created_at === null)
            await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at,legacy_source_id)
              VALUES (${row.event_id},${row.user_id},${row.school_id},${row.status},CAST(NULL AS Timestamp?),${row.legacy_source_id});`;
          else {
            const stamp = toYdbEventRegistrationTimestamp(row.created_at);
            await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at,legacy_source_id)
              VALUES (${row.event_id},${row.user_id},${row.school_id},${row.status},CAST(${stamp} AS Timestamp?),${row.legacy_source_id});`;
          }
        }
        await writeCounter(tx,plan.eventId,plan.counts[i+1]);
        s.next++;
        await updateJournal(tx,runId,expectedDigest,s,'batch_importing');
        return i;
      });
      if (result === -1) {
        for (const chunk of plan.chunks)
          if (!await sql.begin(tx => verifyRows(tx,chunk))) return fail('LARGE_EVENT_TARGET_CHANGED');
        return { ok:true,code:'SYNTHETIC_LARGE_EVENT_IMPORTED',chunks:plan.chunks.length,live_cutover_authorized:false };
      }
      await afterBatch(result);
    }
  } catch { return fail('LARGE_EVENT_IMPORT_INTERRUPTED_OR_CHANGED'); }
}

export async function rollbackSyntheticLargeEvent(options = {}) {
  const { sql, runId, expectedDigest, afterBatch = async () => {} } = options;
  let plan;
  try { plan = prepare(structuredClone({ ...options, sql: undefined, afterBatch: undefined })); }
  catch { return fail('INVALID_LARGE_EVENT_SCOPE'); }
  if (!plan || typeof sql?.begin !== 'function' || typeof afterBatch !== 'function') return fail('INVALID_LARGE_EVENT_SCOPE');
  try {
    const started = await sql.begin(async tx => {
      const j = await readJournal(tx,runId,expectedDigest,plan);
      if (!j) return null;
      if (j.state === 'batch_importing') {
        await updateJournal(tx,runId,expectedDigest,j.snapshot,'batch_rolling_back');
        return 'batch_rolling_back';
      }
      return j.state;
    });
    if (started === 'batch_rolled_back') return { ok:true,code:'SYNTHETIC_LARGE_EVENT_ALREADY_ROLLED_BACK',live_cutover_authorized:false };
    if (started !== 'batch_rolling_back') return fail('LARGE_EVENT_SCOPE_OR_JOURNAL_MISMATCH');
    for (;;) {
      const result = await sql.begin(async tx => {
        const j = await readJournal(tx,runId,expectedDigest,plan);
        if (!j || j.state !== 'batch_rolling_back') throw Error('journal_changed');
        const s = j.snapshot, i = s.next;
        await ensureEvent(tx,plan,s);
        if (i === 0) {
          const total = rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations WHERE event_id=${plan.eventId};`);
          const current = await counter(tx,plan.eventId);
          if (Number(total[0]?.total) !== 0 || ![0,s.initial_occupancy].includes(current)) throw Error('target_changed');
          await writeCounter(tx,plan.eventId,s.initial_occupancy);
          await updateJournal(tx,runId,expectedDigest,s,'batch_rolled_back');
          return -1;
        }
        if (!await verifyPrefix(tx,plan,i) || !await verifyRows(tx,plan.chunks[i-1])) throw Error('target_changed');
        for (const row of plan.chunks[i-1])
          await tx`DELETE FROM fam_event_registrations WHERE event_id=${row.event_id} AND user_id=${row.user_id};`;
        s.next--;
        await writeCounter(tx,plan.eventId,plan.counts[s.next]);
        await updateJournal(tx,runId,expectedDigest,s,'batch_rolling_back');
        return i-1;
      });
      if (result === -1) return { ok:true,code:'SYNTHETIC_LARGE_EVENT_ROLLED_BACK',live_cutover_authorized:false };
      await afterBatch(result);
    }
  } catch { return fail('LARGE_EVENT_ROLLBACK_INTERRUPTED_OR_CHANGED'); }
}
