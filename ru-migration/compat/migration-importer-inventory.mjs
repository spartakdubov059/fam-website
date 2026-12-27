// Reviewed table-to-writer index. Presence of a writer does not imply source
// export, legal approval, completeness, or authorization to import live rows.
export const IMPORTER_TARGETS=Object.freeze({
 'agent-daily-report-ydb-import.mjs':{direct:['fam_agent_daily_reports'],derived:[],auxiliary:[]},
 'school-agent-report-ydb-import.mjs':{direct:['fam_agent_school_daily_reports'],derived:[],auxiliary:['fam_schools','fam_user_profiles']},
 'account-deletion-request-ydb-import.mjs':{direct:['fam_account_deletion_requests'],derived:['fam_account_deletion_open'],auxiliary:['fam_user_profiles']},
 'agent-idea-ydb-import.mjs':{direct:['fam_agent_ideas'],derived:[],auxiliary:['fam_user_profiles']},
 'avatar-review-ydb-import.mjs':{direct:['fam_avatar_reviews'],derived:[],auxiliary:['fam_pending_media','fam_user_profiles','fam_account_suspensions']},
 'profile-avatar-ydb-import.mjs':{direct:[],derived:[],auxiliary:['fam_avatar_reviews','fam_pending_media','fam_user_profiles','fam_listings','fam_idea_images']},
 'event-registration-ydb-import.mjs':{direct:['fam_event_registrations'],derived:['fam_event_occupancy'],auxiliary:['fam_listings','fam_user_profiles']},
 'favorite-ydb-import.mjs':{direct:['fam_favorites'],derived:[],auxiliary:['fam_listings','fam_user_profiles']},
 'feedback-ydb-import.mjs':{direct:['fam_feedbacks'],derived:[],auxiliary:['fam_listings','fam_user_profiles']},
 'idea-image-ydb-import.mjs':{direct:['fam_idea_images','fam_pending_media'],derived:[],auxiliary:['fam_ideas']},
 'idea-ydb-import.mjs':{direct:['fam_ideas'],derived:[],auxiliary:['fam_user_profiles']},
 'listing-ydb-import.mjs':{direct:['fam_listings'],derived:[],auxiliary:['fam_idea_images','fam_avatar_reviews','fam_pending_media','fam_user_profiles']},
 'message-ydb-import.mjs':{direct:['fam_messages'],derived:[],auxiliary:['fam_listings','fam_user_profiles']},
 'notification-read-ydb-import.mjs':{direct:['fam_notification_reads'],derived:[],auxiliary:[]},
 'school-pulse-ydb-import.mjs':{direct:['fam_school_announcements','fam_school_poll_votes','fam_school_polls'],derived:[],auxiliary:['fam_user_profiles']},
 'school-admin-audit-ydb-import.mjs':{direct:['fam_school_admin_audit'],derived:[],auxiliary:['fam_user_profiles']},
 'school-role-request-ydb-import.mjs':{direct:['fam_school_role_requests','fam_school_role_request_audit'],derived:[],auxiliary:['fam_user_profiles']},
 'school-catalog-ydb-import.mjs':{direct:['fam_schools'],derived:[],auxiliary:[]},
 'safety-incident-ydb-import.mjs':{direct:['fam_safety_incidents'],derived:[],auxiliary:['fam_user_profiles']},
 'submission-quota-ydb-import.mjs':{direct:['fam_submission_quotas'],derived:[],auxiliary:['fam_user_profiles']},
 'suspension-ydb-import.mjs':{direct:['fam_account_suspensions'],derived:['fam_account_suspension_audit','fam_account_suspension_open'],auxiliary:['fam_user_profiles']},
});

// Account creation is a separate proof-bound operation, not a bulk profile
// importer. Keep it visible in coverage without counting it as a direct writer.
export const LINK_GATED_TARGETS=Object.freeze({
 'legacy-account-link-ydb.mjs':['fam_user_profiles'],
});

// Minimized history goes to a restricted archive, never the executable task queue.
export const REVIEWED_ARCHIVE_TARGETS=Object.freeze({
 'legacy-agent-event-archive.mjs':Object.freeze({source:'fam_agent_task_events',target:'fam_legacy_agent_event_archive'}),
});

export function classifyMigrationCoverage(tables,policy,targets=IMPORTER_TARGETS,linkGated=LINK_GATED_TARGETS,archives=targets===IMPORTER_TARGETS?REVIEWED_ARCHIVE_TARGETS:{}){
 const allowed=new Set(tables),direct=new Map(),derived=new Map(),gated=new Map(),archived=new Map();
 const nextAction={
  retain_reviewed:'review_then_import',
  derive:'rebuild_from_reconciled_rows',
  reauthorize:'create_fresh_target_proof',
  reconcile:'resolve_before_import',
  restart_controlled:'create_fresh_target_state',
 };
 for(const [writer,scope] of Object.entries(targets)){
  for(const [kind,map] of [['direct',direct],['derived',derived]])for(const table of scope[kind]??[]){
   if(!allowed.has(table)||map.has(table)||direct.has(table)||derived.has(table))throw new Error(`invalid ${kind} writer classification: ${table}`);
   map.set(table,writer);
  }
 }
 for(const [writer,writerTables] of Object.entries(linkGated))for(const table of writerTables){
  if(!allowed.has(table)||gated.has(table)||direct.has(table)||derived.has(table))
   throw new Error(`invalid link-gated writer classification: ${table}`);
  gated.set(table,writer);
 }
 for(const [writer,{source,target}] of Object.entries(archives)){
  if(!allowed.has(source)||policy[source]?.disposition!=='retain_reviewed'||!/^fam_[a-z0-9_]+$/.test(target)
    ||allowed.has(target)||archived.has(source)||direct.has(source)||derived.has(source)||gated.has(source))
   throw new Error(`invalid reviewed archive classification: ${source}`);
  archived.set(source,{writer,target});
 }
 return Object.freeze([...tables].sort().map(table=>Object.freeze({
  table,
  status:direct.has(table)?'direct':derived.has(table)?'derived':gated.has(table)?'link_gated':archived.has(table)?'reviewed_archive':'no_writer',
  writer:direct.get(table)??derived.get(table)??gated.get(table)??archived.get(table)?.writer??null,
  archive_target:archived.get(table)?.target??null,
  disposition:policy[table]?.disposition??null,
  next_action:gated.has(table)?'require_both_account_proofs_before_link':archived.has(table)?'require_row_review_before_minimized_archive':nextAction[policy[table]?.disposition]??'UNCLASSIFIED',
  required_review:policy[table]?.required_review??null,
 })));
}
