import { createHash } from 'node:crypto';
import { toYdbTimestamp } from './notification-read-ydb-import.mjs';

const types = new Set(['created','claimed','started','progress','blocked','completed','failed','cancelled','retry_scheduled']);
const actors = new Set(['fam-agent-inspector','fam-ru-safe-worker-v1','fam-agent-qwen-coder-v1','system','boss','reviewer','legal','developer','tester','liaison','advisor','supervisor']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok: false, code, live_import_authorized: false });
const fields = ['source_id','task_id','event_type','actor_code','source_digest','created_at'];
const SQL = `SELECT id::text AS source_id, task_id::text, event_type,
  CASE WHEN actor = ANY($3::text[]) THEN actor ELSE 'redacted' END AS actor_code,
  encode(sha256(convert_to(jsonb_build_array(id::text,task_id::text,event_type,actor,summary,metadata,
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,'UTF8')),'hex') AS source_digest,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
  FROM private.fam_agent_task_events WHERE ($1::bigint IS NULL OR id > $1::bigint)
  ORDER BY id ASC LIMIT $2`;
function valid(row) {
  if (!exact(row, fields) || !id(row.source_id) || typeof row.task_id !== 'string' || !uuid.test(row.task_id) || !types.has(row.event_type)
      || !(actors.has(row.actor_code) || row.actor_code === 'redacted') || !hex(row.source_digest)
      || typeof row.created_at !== 'string') return false;
  try { toYdbTimestamp(row.created_at); return true; } catch { return false; }
}

// Validate and snapshot a minimized archive without granting live import authority.
export function validateAgentEventArchivePlan(plan, current = Date.now()) {
  if (!exact(plan, ['ok','rows','excluded','source_digest','archive_digest','live_import_authorized'])
      || plan.ok !== true || plan.live_import_authorized !== false || !Array.isArray(plan.rows)
      || plan.rows.length > 10000 || !Number.isSafeInteger(plan.excluded) || plan.excluded < 0
      || !hex(plan.source_digest) || !hex(plan.archive_digest) || hash(plan.rows) !== plan.archive_digest) return fail('INVALID_ARCHIVE_PLAN');
  const records = plan.rows.map(row => Object.freeze({ ...row }));
  let previous = 0n;
  if (!Number.isSafeInteger(current)) return fail('INVALID_ARCHIVE_CLOCK');
  for (const row of records) {
    if (!valid(row) || BigInt(row.source_id) <= previous) return fail('INVALID_ARCHIVE_ROW');
    previous = BigInt(row.source_id);
    const age = current - Date.parse(row.created_at);
    if (age < 0 || age >= 180 * 86400000) return fail('ARCHIVE_RETENTION_REVIEW_REQUIRED');
  }
  return { ok: true, rows: Object.freeze(records), excluded: plan.excluded, source_digest: plan.source_digest,
    archive_digest: plan.archive_digest, live_import_authorized: false };
}

// Archive only. Historical task IDs are provenance, never executable queue entries.
// The caller must separately establish authority for the reviewed plan.
export function createYdbAgentEventArchiveWriter(sql, { now = Date.now, requireCompleteTarget = false } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function' || typeof now !== 'function'
      || typeof requireCompleteTarget !== 'boolean') {
    throw new TypeError('transactional query client required');
  }
  const rows = result => { if (!Array.isArray(result?.[0])) throw new Error('invalid query result'); return result[0]; };
  return Object.freeze({ async importBatch(plan) {
    const checked = validateAgentEventArchivePlan(plan, now());
    if (!checked.ok) return checked;
    const records = checked.rows, excluded = checked.excluded;
    try { return await sql.begin(async tx => {
      const expected = new Set(records.map(row => row.source_id));
      async function checkInventory(complete) {
        const found = rows(await tx`SELECT source_id FROM fam_legacy_agent_event_archive LIMIT 10001;`);
        const seen = new Set();
        for (const row of found) {
          if (!exact(row, ['source_id']) || !id(row.source_id) || !expected.has(row.source_id) || seen.has(row.source_id))
            throw new Error('archive inventory conflict');
          seen.add(row.source_id);
        }
        if (complete && seen.size !== expected.size) throw new Error('archive inventory incomplete');
      }
      if (requireCompleteTarget) await checkInventory(false);
      let inserted = 0, unchanged = 0;
      for (const row of records) {
        const time = toYdbTimestamp(row.created_at);
        const existing = rows(await tx`SELECT task_id = ${row.task_id} AS same_task, event_type = ${row.event_type} AS same_type,
          actor_code = ${row.actor_code} AS same_actor, source_digest = ${row.source_digest} AS same_digest,
          created_at = CAST(${time} AS Timestamp) AS same_time FROM fam_legacy_agent_event_archive WHERE source_id = ${row.source_id};`);
        if (existing.length) {
          const checks = ['same_task','same_type','same_actor','same_digest','same_time'];
          if (existing.length !== 1 || !exact(existing[0], checks) || checks.some(key => existing[0][key] !== true)) throw new Error('archive conflict');
          unchanged++; continue;
        }
        await tx`INSERT INTO fam_legacy_agent_event_archive (source_id, task_id, event_type, actor_code, source_digest, created_at)
          VALUES (${row.source_id}, ${row.task_id}, ${row.event_type}, ${row.actor_code}, ${row.source_digest}, Unwrap(CAST(${time} AS Timestamp)));`;
        inserted++;
      }
      if (requireCompleteTarget) await checkInventory(true);
      return { ok: true, code: 'AGENT_EVENT_ARCHIVE_IMPORTED', inserted, unchanged, excluded, live_import_authorized: false };
    }); } catch { return fail('AGENT_EVENT_ARCHIVE_CONFLICT_OR_WRITE_FAILED'); }
  } });
}

// Read-only source. Raw summaries, metadata and unknown actor names never leave PostgreSQL.
export function createPostgresAgentEventArchiveReader(pool) {
  if (typeof pool?.connect !== 'function') throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({ async readSnapshot({ pageSize = 100, maxRows = 10000 } = {}) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
        || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10000) return fail('INVALID_EXPORT_CONFIG');
    let client, transaction = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); transaction = true;
      // Fail if row-level security would silently filter the source.
      await client.query('SET LOCAL row_security = off');
      await client.query("SET LOCAL statement_timeout = '10s'");
      const rows = []; let after = null;
      for (;;) {
        const page = await client.query(SQL, [after, pageSize, [...actors]]);
        if (!Array.isArray(page?.rows) || page.rows.length > pageSize || rows.length + page.rows.length > maxRows) throw Error();
        for (const row of page.rows) {
          if (!valid(row) || (after !== null && BigInt(row.source_id) <= BigInt(after))) throw Error();
          rows.push(Object.freeze({ ...row })); after = row.source_id;
        }
        if (page.rows.length < pageSize) break;
      }
      await client.query('COMMIT'); transaction = false;
      return { ok: true, rows: Object.freeze(rows), digest: hash(rows) };
    } catch {
      if (transaction) try { await client.query('ROLLBACK'); } catch { /* release below */ }
      return fail('AGENT_EVENT_SOURCE_FAILED');
    } finally { try { client?.release(); } catch { /* connection owner handles cleanup */ } }
  } });
}

// Every source row needs an explicit decision bound to the full source digest.
// A manifest is a data gate only and does not establish reviewer authority.
export async function prepareAgentEventArchive({ reader, decisions, nowMs = Date.now(), pageSize = 100, maxRows = 10000 } = {}) {
  if (typeof reader?.readSnapshot !== 'function' || !Array.isArray(decisions) || decisions.length > 10000
      || !Number.isSafeInteger(nowMs)) return fail('INVALID_ARCHIVE_REQUEST');
  let first, second;
  try { first = await reader.readSnapshot({ pageSize, maxRows }); second = await reader.readSnapshot({ pageSize, maxRows }); }
  catch { return fail('AGENT_EVENT_SOURCE_FAILED'); }
  if (!first?.ok || !second?.ok || !Array.isArray(first.rows) || !Array.isArray(second.rows)
      || first.digest !== hash(first.rows) || second.digest !== hash(second.rows) || first.digest !== second.digest
      || first.rows.length !== second.rows.length) return fail('AGENT_EVENT_SOURCE_CHANGED');
  const manifest = new Map();
  for (const item of decisions) {
    if (!exact(item, ['source_id','source_digest','decision']) || !id(item.source_id) || !hex(item.source_digest)
        || !['retain_minimized','exclude'].includes(item.decision) || manifest.has(item.source_id)) return fail('INVALID_ARCHIVE_DECISION');
    manifest.set(item.source_id, item);
  }
  if (manifest.size !== second.rows.length) return fail('ARCHIVE_REVIEW_REQUIRED');
  const retained = []; let excluded = 0, previous = 0n;
  for (const row of second.rows) {
    if (!valid(row) || BigInt(row.source_id) <= previous) return fail('INVALID_ARCHIVE_ROW');
    previous = BigInt(row.source_id);
    const decision = manifest.get(row.source_id);
    if (!decision || decision.source_digest !== row.source_digest) return fail('ARCHIVE_REVIEW_REQUIRED');
    if (decision.decision === 'exclude') { excluded++; continue; }
    const age = nowMs - Date.parse(row.created_at);
    if (age < 0 || age >= 180 * 86400000) return fail('ARCHIVE_RETENTION_REVIEW_REQUIRED');
    retained.push(Object.freeze({ ...row }));
  }
  return { ok: true, rows: Object.freeze(retained), excluded, source_digest: second.digest,
    archive_digest: hash(retained), live_import_authorized: false };
}
