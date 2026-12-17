import { createHash } from 'node:crypto';
import { createListingYdbImporter } from './listing-ydb-import.mjs';
import { createFavoriteYdbImporter } from './favorite-ydb-import.mjs';
import { createMessageYdbImporter } from './message-ydb-import.mjs';
import { createNotificationReadYdbImporter } from './notification-read-ydb-import.mjs';

// Disposable synthetic, non-event listings without media only. The ownership
// journal and all four imports commit in the same transaction. No live cutover.
const factories = [createListingYdbImporter, createFavoriteYdbImporter,
  createMessageYdbImporter, createNotificationReadYdbImporter];
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const rows = result => {
  if (!Array.isArray(result?.[0])) throw Error('invalid_query_result');
  return result[0];
};
const digest = plans => createHash('sha256').update(JSON.stringify(plans)).digest('hex');
const ownershipDigest = (runId, planDigest, ownership) => digest([runId, planDigest, ownership]);
function valid(plans, runId, expectedDigest) {
  try { return typeof runId === 'string' && /^synthetic-rollback-[a-z0-9-]{8,80}$/.test(runId)
    && typeof expectedDigest === 'string' && /^[a-f0-9]{64}$/.test(expectedDigest)
    && Array.isArray(plans) && plans.length === 4 && plans.every(p => p?.ok === true
      && p.live_import_authorized === false && Array.isArray(p.listings ?? p.rows)
      && (p.listings ?? p.rows).length > 0 && (p.listings ?? p.rows).length <= 100)
    && plans[0].code === 'LISTING_MAPPING_READY' && Array.isArray(plans[0].listings)
    && plans[0].listings.every(r => r.is_event === false && r.image_key === ''
      && typeof r.school_id === 'string' && r.school_id.startsWith('synthetic-'))
    && plans[3].rows.every(r => typeof r.notification_key === 'string' && r.notification_key.startsWith('synthetic-'))
    && digest(plans) === expectedDigest; } catch { return false; }
}
function bound(tx, readOnly = false) {
  const query = (strings, ...values) => {
    if (readOnly && !/^\s*SELECT\b/i.test(strings[0])) throw Error('rollback_verification_write');
    return tx(strings, ...values);
  };
  query.begin = callback => callback(query);
  return query;
}
async function exists(tx, index, r) {
  if (index === 0) return rows(await tx`SELECT id FROM fam_listings WHERE id=${r.id} LIMIT 2;`).length;
  if (index === 1) return rows(await tx`SELECT user_id FROM fam_favorites
    WHERE user_id=${r.user_id} AND listing_id=${r.listing_id} LIMIT 2;`).length;
  if (index === 2) return rows(await tx`SELECT id FROM fam_messages WHERE id=${r.id} LIMIT 2;`).length;
  return rows(await tx`SELECT user_id FROM fam_notification_reads
    WHERE user_id=${r.user_id} AND notification_key=${r.notification_key} LIMIT 2;`).length;
}
async function remove(tx, index, r) {
  if (index === 0) await tx`DELETE FROM fam_listings WHERE id=${r.id};`;
  else if (index === 1) await tx`DELETE FROM fam_favorites WHERE user_id=${r.user_id} AND listing_id=${r.listing_id};`;
  else if (index === 2) await tx`DELETE FROM fam_messages WHERE id=${r.id};`;
  else await tx`DELETE FROM fam_notification_reads WHERE user_id=${r.user_id} AND notification_key=${r.notification_key};`;
}
export const syntheticRollbackPlanDigest = digest;

export async function importSyntheticRollbackScope({ sql, runId, plans, expectedDigest } = {}) {
  try { plans = structuredClone(plans); } catch { return fail('INVALID_ROLLBACK_SCOPE'); }
  if (typeof sql?.begin !== 'function' || !valid(plans, runId, expectedDigest)) return fail('INVALID_ROLLBACK_SCOPE');
  try {
    return await sql.begin(async tx => {
      const journal = rows(await tx`SELECT plan_digest,state FROM fam_synthetic_rollback_journal WHERE run_id=${runId};`);
      if (journal.length) return fail('ROLLBACK_RUN_ALREADY_EXISTS');
      const ownership = [];
      for (let i = 0; i < plans.length; i++) {
        const flags = [];
        for (const row of plans[i].listings ?? plans[i].rows) {
          const count = await exists(tx, i, row);
          if (count > 1) throw Error('ambiguous_target');
          flags.push(count === 0);
        }
        ownership.push(flags);
      }
      for (let i = 0; i < plans.length; i++) {
        const result = await factories[i](bound(tx)).importBatch(plans[i]);
        if (!result.ok || result.inserted !== ownership[i].filter(Boolean).length) throw Error('import_failed:' + i + ':' + result.code);
      }
      await tx`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
        VALUES (${runId},${expectedDigest},${JSON.stringify(ownership)},${ownershipDigest(runId, expectedDigest, ownership)},'imported');`;
      return { ok: true, code: 'SYNTHETIC_ROLLBACK_SCOPE_IMPORTED', live_cutover_authorized: false };
    });
  } catch { return fail('SYNTHETIC_SCOPE_IMPORT_ROLLED_BACK'); }
}

export async function rollbackSyntheticScope({ sql, runId, plans, expectedDigest, beforeCommit = async () => {} } = {}) {
  try { plans = structuredClone(plans); } catch { return fail('INVALID_ROLLBACK_SCOPE'); }
  if (typeof sql?.begin !== 'function' || typeof beforeCommit !== 'function'
      || !valid(plans, runId, expectedDigest)) return fail('INVALID_ROLLBACK_SCOPE');
  try {
    return await sql.begin(async tx => {
      const journal = rows(await tx`SELECT plan_digest,ownership_json,ownership_digest,state FROM fam_synthetic_rollback_journal WHERE run_id=${runId};`);
      if (journal.length !== 1 || journal[0].plan_digest !== expectedDigest) return fail('ROLLBACK_JOURNAL_MISMATCH');
      if (journal[0].state === 'rolled_back') return { ok: true, code: 'SYNTHETIC_SCOPE_ALREADY_ROLLED_BACK', live_cutover_authorized: false };
      if (journal[0].state !== 'imported') return fail('ROLLBACK_JOURNAL_MISMATCH');
      const ownership = JSON.parse(journal[0].ownership_json);
      if (ownershipDigest(runId, expectedDigest, ownership) !== journal[0].ownership_digest
        || !Array.isArray(ownership) || ownership.length !== 4 || ownership.some((flags, i) =>
        !Array.isArray(flags) || flags.length !== (plans[i].listings ?? plans[i].rows).length
        || flags.some(flag => typeof flag !== 'boolean'))) return fail('ROLLBACK_JOURNAL_MISMATCH');
      // Reuse the complete field comparisons from each importer without allowing
      // any repair or insertion. A changed or missing row blocks the whole rollback.
      for (let i = 0; i < plans.length; i++) {
        const result = await factories[i](bound(tx, true)).importBatch(plans[i]);
        if (!result.ok || result.inserted !== 0 || result.unchanged !== ownership[i].length)
          return fail('ROLLBACK_TARGET_CHANGED');
      }
      // Never remove a listing acquired by another workflow after import.
      const favorites = plans[1].rows, messages = plans[2].rows;
      for (const [index, listing] of plans[0].listings.entries()) {
        if (!ownership[0][index]) continue;
        const refs = rows(await tx`SELECT user_id FROM fam_favorites WHERE listing_id=${listing.id} LIMIT 1001;`);
        const msgs = rows(await tx`SELECT id FROM fam_messages WHERE listing_id=${listing.id} LIMIT 1001;`);
        const pending = rows(await tx`SELECT id FROM fam_pending_messages WHERE listing_id=${listing.id} LIMIT 1;`);
        const registrations = rows(await tx`SELECT user_id FROM fam_event_registrations WHERE event_id=${listing.id} LIMIT 1;`);
        const occupancy = rows(await tx`SELECT event_id FROM fam_event_occupancy WHERE event_id=${listing.id} LIMIT 1;`);
        if (refs.length > 1000 || msgs.length > 1000 || pending.length || registrations.length || occupancy.length
            || refs.some(ref => !favorites.some((f, j) => ownership[1][j] && f.listing_id === listing.id && f.user_id === ref.user_id))
            || msgs.some(ref => !messages.some((m, j) => ownership[2][j] && m.id === ref.id)))
          return fail('ROLLBACK_EXTERNAL_DEPENDENCY');
      }
      for (let i = 3; i >= 0; i--) {
        const items = plans[i].listings ?? plans[i].rows;
        for (let j = 0; j < items.length; j++) if (ownership[i][j]) await remove(tx, i, items[j]);
      }
      await beforeCommit();
      await tx`UPDATE fam_synthetic_rollback_journal SET state='rolled_back' WHERE run_id=${runId};`;
      return { ok: true, code: 'SYNTHETIC_SCOPE_ROLLED_BACK', live_cutover_authorized: false };
    });
  } catch { return fail('SYNTHETIC_ROLLBACK_ABORTED'); }
}
