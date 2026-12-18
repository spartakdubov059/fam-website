import { createHash } from 'node:crypto';
import { MIGRATION_SOURCE_CATALOG } from './coordinated-migration-catalog.mjs';
import { prepareAvatarReviewImportPlan } from './avatar-review-ydb-import.mjs';
import { prepareLinkedIdeaQueue } from './linked-idea-queue.mjs';
import { prepareLinkedLegacyEvents } from './linked-legacy-events.mjs';
import { toLegacyEventListingImportPlan } from './legacy-event-migration.mjs';
import { prepareLinkedDispositions } from './linked-dispositions.mjs';

// Order follows the dependencies in synthetic-linked-rehearsal. Account linking,
// school catalog, archives and moderation queues have separate guarded handlers.
const SCOPE = Object.freeze([
  ['LISTING_SOURCE_EXPORTED', 'public.listings'],
  ['FAVORITE_SOURCE_EXPORTED', 'public.favorites'],
  ['MESSAGE_SOURCE_EXPORTED', 'public.messages'],
  ['NOTIFICATION_READ_SOURCE_EXPORTED', 'public.notification_reads'],
  ['EVENT_REGISTRATION_SOURCE_EXPORTED', 'public.event_registrations'],
  ['SCHOOL_PULSE_SOURCE_EXPORTED', 'public.fam_school_announcements'],
  ['IDEA_SOURCE_EXPORTED', 'public.ideas'],
  ['FEEDBACK_SOURCE_EXPORTED', 'public.feedbacks'],
  ['SCHOOL_ROLE_REQUEST_SOURCE_EXPORTED', 'public.school_admin_requests'],
  ['SUSPENSION_SOURCE_EXPORTED', 'public.account_suspensions'],
  ['SAFETY_SOURCE_EXPORTED', 'public.fam_safety_incidents'],
  ['SCHOOL_ADMIN_AUDIT_SOURCE_EXPORTED', 'public.council_admin_audit'],
  ['AGENT_IDEA_SOURCE_EXPORTED', 'private.fam_agent_ideas'],
  ['SCHOOL_AGENT_REPORT_SOURCE_EXPORTED', 'private.fam_agent_school_daily_reports'],
  ['DELETION_REQUEST_SOURCE_EXPORTED', 'public.account_deletion_requests'],
  ['SUBMISSION_QUOTA_SOURCE_EXPORTED', 'private.content_rate_limits'],
]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok: false, code, live_cutover_authorized: false });
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Assemble only the linked domain steps. This does not execute imports and is
// deliberately not a certificate for the remaining catalog or for live data.
export function prepareLinkedExportPlan(batch, { requireCatalogScope = false } = {}) {
  try {
    if (requireCatalogScope && !hex(batch?.scope_digest)) return fail('CATALOG_SCOPE_REQUIRED');
    if (batch?.ok !== true || batch.code !== 'COORDINATED_SOURCES_EXPORTED'
      || batch.live_import_authorized !== false || !Array.isArray(batch.exports)
      || !Array.isArray(batch.evidence) || !hex(batch.manifest_digest)) return fail('INVALID_COORDINATED_EXPORT');
    const manifest = ['fam-ru-coordinated-export-v3', batch.scope_digest ?? null, batch.evidence];
    if ((batch.scope_digest !== undefined && !hex(batch.scope_digest)) || hash(manifest) !== batch.manifest_digest)
      return fail('COORDINATED_MANIFEST_MISMATCH');
    const byCode = new Map();
    for (const result of batch.exports) {
      // The minimized event archive returns a source digest without a code.
      const code = result?.code ?? (result?.source_table === 'private.fam_agent_task_events'
        && hex(result.source_digest) && Array.isArray(result.rows) ? 'AGENT_EVENT_ARCHIVE' : null);
      // Restart dispositions share a code but cover distinct source tables.
      const key = code === 'RESTART_DISPOSITION_REVIEWED' && typeof result.source_table === 'string'
        ? code + ':' + result.source_table : code;
      if (result?.ok !== true || result.live_import_authorized !== false || typeof code !== 'string'
        || byCode.has(key)) return fail('INVALID_OR_DUPLICATE_EXPORT');
      byCode.set(key, result);
    }
    if (batch.evidence.length !== batch.exports.length
      || [...byCode.values()].some(result => {
        const payloadDigest = hash(result);
        return batch.evidence.filter(item => item?.payload_digest === payloadDigest).length !== 1;
      })) return fail('LINKED_EXPORT_EVIDENCE_MISMATCH');
    // A security-reviewed full catalog export must account for every source,
    // including separately handled archives, account staging and dispositions.
    if (batch.scope_digest !== undefined) {
      const tables = batch.evidence.flatMap(item => Array.isArray(item?.tables) ? item.tables : []);
      const expected = new Set(MIGRATION_SOURCE_CATALOG.map(item => item.table));
      if (tables.length !== expected.size || new Set(tables).size !== expected.size
        || tables.some(table => !expected.has(table))
        || !byCode.has('REPORT_SOURCE_EXPORTED') || !byCode.has('SCHOOL_CATALOG_SOURCE_EXPORTED')
        || !byCode.has('AGENT_EVENT_ARCHIVE') || !byCode.has('LEGACY_PROFILES_EXPORTED')
        || Number(byCode.has('AVATAR_QUEUE_SOURCE_EXPORTED')) + Number(byCode.has('AVATAR_QUEUE_EMPTY_REVIEWED')) !== 1
        || !byCode.has('IDEA_QUEUE_SOURCE_EXPORTED') || !byCode.has('LEGACY_EVENT_SOURCE_EXPORTED'))
        return fail('COMPLETE_EXPORT_COVERAGE_REQUIRED');
    }
    const plans = [];
    // Complete catalog exports include the global report source, even if empty.
    const scope = [...SCOPE];
    if (byCode.has('REPORT_SOURCE_EXPORTED'))
      scope.push(['REPORT_SOURCE_EXPORTED', 'private.fam_agent_daily_reports']);
    if (byCode.has('SCHOOL_CATALOG_SOURCE_EXPORTED') && byCode.has('REPORT_SOURCE_EXPORTED')) {
      scope.push(['SCHOOL_CATALOG_SOURCE_EXPORTED', 'public.schools']);
    }
    if (scope.length === 18 && byCode.has('AGENT_EVENT_ARCHIVE'))
      scope.push(['AGENT_EVENT_ARCHIVE', 'private.fam_agent_task_events']);
    if (scope.length === 19 && byCode.has('LEGACY_PROFILES_EXPORTED'))
      scope.push(['LEGACY_PROFILES_EXPORTED', 'public.profiles']);
    for (const [code, table] of scope) {
      const result = byCode.get(code);
      if (!result) return fail('LINKED_EXPORT_MISSING');
      const names = result.source_tables ?? [result.source_table];
      const sourceDigest = result.snapshot_digest ?? result.source_digest;
      const evidence = batch.evidence.filter(item => Array.isArray(item?.tables) && item.tables.includes(table));
      if (!Array.isArray(names) || !names.includes(table) || !hex(sourceDigest)
        || evidence.length !== 1 || evidence[0].digest !== sourceDigest || evidence[0].payload_digest !== hash(result)
        || !Array.isArray(names) || names.some(name => typeof name !== 'string'))
        return fail('LINKED_EXPORT_EVIDENCE_MISMATCH');
      let plan = result.mapping;
      if (code === 'AGENT_EVENT_ARCHIVE') {
        const { source_table, ...archive } = result;
        plan = archive;
      } else if (code === 'LEGACY_PROFILES_EXPORTED') {
        plan = result;
      } else if (code === 'IDEA_SOURCE_EXPORTED') {
        if (!result.content?.ideas || !result.media) return fail('LINKED_MAPPING_MISSING');
        plan = { ...result, ideas: result.content.ideas };
      } else if (code === 'EVENT_REGISTRATION_SOURCE_EXPORTED') {
        if (!result.occupancy?.ok) return fail('LINKED_MAPPING_MISSING');
        plan = { ...plan, occupancy: result.occupancy };
      }
      if (plan?.ok !== true || plan.live_import_authorized !== false) return fail('LINKED_MAPPING_MISSING');
      plans.push(structuredClone(plan));
      byCode.delete(code);
    }
    if (plans.length === 20) {
      const profiles = plans[19];
      if (!Array.isArray(profiles.pending_avatar_media) || !hex(profiles.avatar_media_manifest_sha256))
        return fail('LINKED_MAPPING_MISSING');
      plans.push({ok:true,code:'PROFILE_AVATAR_LINKED_PLAN',rows:structuredClone(profiles.pending_avatar_media),
        profile_manifest_sha256:profiles.stage_manifest_sha256,
        media_manifest_sha256:profiles.avatar_media_manifest_sha256,live_import_authorized:false});
      const queue = byCode.get('AVATAR_QUEUE_SOURCE_EXPORTED') ?? byCode.get('AVATAR_QUEUE_EMPTY_REVIEWED');
      if (queue) {
        const evidence = batch.evidence.filter(item => item?.tables?.includes('private.avatar_image_moderation_queue'));
        if (!queue.source_tables?.includes('private.avatar_image_moderation_queue') || !hex(queue.source_digest)
          || evidence.length !== 1 || evidence[0].digest !== queue.source_digest || evidence[0].payload_digest !== hash(queue))
          return fail('LINKED_EXPORT_EVIDENCE_MISMATCH');
        if (queue.code === 'AVATAR_QUEUE_SOURCE_EXPORTED' ? !prepareAvatarReviewImportPlan(queue.mapping).ok
          : queue.disposition !== 'no_rows_verified' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(queue.reviewed_by))
          return fail('LINKED_MAPPING_MISSING');
        plans.push({ok:true,code:'AVATAR_QUEUE_LINKED_PLAN',rows:structuredClone(queue.mapping?.reviews ?? []),
          exported:structuredClone(queue),live_import_authorized:false});
        byCode.delete(queue.code);
      }
      const ideasQueue = byCode.get('IDEA_QUEUE_SOURCE_EXPORTED');
      if (ideasQueue && queue) {
        const evidence = batch.evidence.filter(item => item?.tables?.includes('private.idea_image_moderation_queue'));
        if (ideasQueue.source_table !== 'private.idea_image_moderation_queue' || !hex(ideasQueue.source_digest)
          || evidence.length !== 1 || evidence[0].digest !== ideasQueue.source_digest || evidence[0].payload_digest !== hash(ideasQueue)
          || ideasQueue.mapping?.ok !== true || ideasQueue.mapping.code !== 'IDEA_QUEUE_RECONCILED'
          || ideasQueue.mapping.live_import_authorized !== false || !Array.isArray(ideasQueue.mapping.receipts))
          return fail('LINKED_EXPORT_EVIDENCE_MISMATCH');
        const linkedQueue={ok:true,code:'IDEA_QUEUE_LINKED_PLAN',rows:structuredClone(ideasQueue.mapping.receipts),
          source_digest:ideasQueue.source_digest,live_import_authorized:false};
        if(!prepareLinkedIdeaQueue(linkedQueue,plans[6]).ok)return fail('LINKED_MAPPING_MISSING');
        plans.push(linkedQueue);
        byCode.delete(ideasQueue.code);
      }
      const events=byCode.get('LEGACY_EVENT_SOURCE_EXPORTED');
      if(events&&plans.length===23){
        const evidence=batch.evidence.filter(item=>item?.tables?.includes('public.events'));
        if(events.source_table!=='public.events'||!hex(events.source_digest)||!hex(events.snapshot_digest)
          ||evidence.length!==1||evidence[0].digest!==events.snapshot_digest||evidence[0].payload_digest!==hash(events))
          return fail('LINKED_EXPORT_EVIDENCE_MISMATCH');
        const listings=toLegacyEventListingImportPlan(events.mapping);
        if(!listings.ok)return fail('LINKED_MAPPING_MISSING');
        const plan={ok:true,code:'LEGACY_EVENTS_LINKED_PLAN',rows:structuredClone(listings.listings),
          review_plan:structuredClone(events.mapping),source_digest:events.source_digest,
          snapshot_digest:events.snapshot_digest,live_import_authorized:false};
        if(!prepareLinkedLegacyEvents(plan,plans[0].listings).ok)return fail('LINKED_MAPPING_MISSING');
        plans.push(plan);
        byCode.delete(events.code);
      }
      if(batch.scope_digest!==undefined&&plans.length===24){
        const remaining=[...byCode.values()];
        const dispositions=prepareLinkedDispositions(remaining,batch.evidence);
        if(!dispositions.ok)return fail('LINKED_DISPOSITION_COVERAGE_REQUIRED');
        plans.push(dispositions);
        byCode.clear();
      }
    }
    // A catalog-scoped export must produce every linked step and consume all receipts.
    if (batch.scope_digest !== undefined && (plans.length !== 25 || byCode.size !== 0))
      return fail('LINKED_PLAN_COVERAGE_REQUIRED');
    return { ok: true, code: 'LINKED_EXPORT_PLAN_READY', plans,
      source_manifest_digest: batch.manifest_digest, separate_exports: [...byCode.keys()].sort(),
      live_cutover_authorized: false };
  } catch { return fail('INVALID_COORDINATED_EXPORT'); }
}
