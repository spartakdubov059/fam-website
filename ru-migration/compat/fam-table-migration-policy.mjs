// Planning policy only: no production database client, credentials or writes.
import { RU_MIGRATION_TABLES } from './synthetic-batch-migration.mjs';
const rows=[
  [
    "fam_account_deletion_jobs",
    "reconcile",
    "Identities and durable deletion intent; reconcile pending operations under approved retention/deletion deadlines, keep account inactive, issue new lease only after object inventory; never copy claim token or old OAuth subject."
  ],
  [
    "fam_account_deletion_open",
    "derive",
    "Rebuild unique open-request index from reconciled requests; reject multiple open requests and conflicting school/target."
  ],
  [
    "fam_account_deletion_requests",
    "reconcile",
    "Preserve necessary review and pending status, original timestamps and links; reconcile processing state and lawful deletion deadlines; no accidental reactivation."
  ],
  [
    "fam_account_suspension_audit",
    "retain_reviewed",
    "RU-only derived audit (source has no separate audit table): reconstruct only issue/lift events proven by source created_at/lifted_at and actor links; bind a per-row retain/exclude decision to the source-row SHA-256, exclude missing-actor rows explicitly, preserve source event times and school scope, and restrict access. This review gate is not legal approval."
  ],
  [
    "fam_account_suspension_open",
    "derive",
    "Derive from unexpired, unlifted restrictions after reconciliation; no suspended account may become active during import."
  ],
  [
    "fam_account_suspensions",
    "reconcile",
    "Preserve valid active restrictions and lawful history; retain issue/lift/expiry fields; reject contradictions and check identity/school links."
  ],
  [
    "fam_agent_daily_digest_tasks",
    "restart_controlled",
    "Do not copy live leases or retry tokens; reconcile pending work and regenerate safe aggregate jobs without double execution."
  ],
  [
    "fam_agent_daily_reports",
    "retain_reviewed",
    "Only necessary aggregate reports after content and retention review; no student identifiers, raw prompts or model output."
  ],
  [
    "fam_agent_ideas",
    "retain_reviewed",
    "Review necessary suggestion history and human decisions; minimize notes and reviewer identity; no automatic action or publication."
  ],
  [
    "fam_agent_inspector_signals",
    "restart_controlled",
    "Reconcile deduplication and cooldown state against approved sanitized event ledger; don't blindly replay old signals or task IDs."
  ],
  [
    "fam_agent_school_daily_reports",
    "retain_reviewed",
    "Only approved aggregate school reports after minimization and small-group disclosure review."
  ],
  [
    "fam_agent_task_events",
    "retain_reviewed",
    "Preserve necessary sanitized terminal audit evidence under original TTL; reject secrets, arbitrary summaries and pupil data."
  ],
  [
    "fam_agent_tasks",
    "restart_controlled",
    "Do not resume legacy tasks or copy claims, prompts, payloads or permissions automatically; independently approve safe work and reconcile old execution."
  ],
  [
    "fam_avatar_reviews",
    "reconcile",
    "Preserve necessary review state only after private object reconciliation and verified owner/school links; no implicit approval."
  ],
  [
    "fam_event_occupancy",
    "derive",
    "Recompute from eligible registrations and event capacity; compare against source count and investigate discrepancies."
  ],
  [
    "fam_event_registrations",
    "retain_reviewed",
    "Preserve eligible registration status, event/user/school links and timestamps; check capacity and duplicates."
  ],
  [
    "fam_feedbacks",
    "retain_reviewed",
    "Preserve source feedback ID, listing link, rating, text and timestamp only after review of lawful purpose and retention; keep author identity private and never expose it in public responses."
  ],
  [
    "fam_favorites",
    "retain_reviewed",
    "Preserve lawful user/listing links with timestamps and same-school scope; do not resurrect deleted targets."
  ],
  [
    "fam_idea_images",
    "retain_reviewed",
    "Copy only lawful private objects with independent byte hashes, ownership, review state and exact idea links."
  ],
  [
    "fam_ideas",
    "retain_reviewed",
    "Preserve necessary private content, review state and original timestamps; no visibility expansion or foreign moderation."
  ],
  [
    "fam_initial_school_admin_bootstrap",
    "reconcile",
    "Preserve verified bootstrap history or fail closed until authorized operator establishes marker; never reset to permit another first-admin grant."
  ],
  [
    "fam_listings",
    "retain_reviewed",
    "Preserve eligible listing content, event fields, state, owner and school; independently reconcile private media."
  ],
  [
    "fam_messages",
    "retain_reviewed",
    "Only if chat has approved legal basis and retention; preserve exact read state, participants, listing, school and timestamps; no external AI."
  ],
  [
    "fam_notification_reads",
    "retain_reviewed",
    "Preserve actual read markers only, under original TTL; never convert unread notifications into read markers."
  ],
  [
    "fam_pending_media",
    "reconcile",
    "Reconcile private object inventory and owner/status/expiry; no legacy claim token or lease; restrict stale/orphaned media."
  ],
  [
    "fam_pending_messages",
    "restart_controlled",
    "The reviewed source catalog has no public.pending_messages table. Initialize this RU-only moderation queue empty; never infer or recreate pending rows from approved messages."
  ],
  [
    "fam_profile_requests",
    "restart_controlled",
    "The reviewed source catalog has no RU profile-onboarding request table. Initialize this temporary RU queue empty; do not repurpose school_admin_requests as profile signup data."
  ],
  [
    "fam_role_email_verifications",
    "reauthorize",
    "Never import old email/code digests or verified state; reverify with target provider and fresh secret under authorized procedure."
  ],
  [
    "fam_safety_incidents",
    "retain_reviewed",
    "Necessary minimized school-scoped evidence only, original 90-day TTL unless lawful reviewed exception; no raw chats or uncontrolled external access."
  ],
  [
    "fam_school_admin_audit",
    "retain_reviewed",
    "Preserve necessary role-change evidence with actual actor/target, school and original timestamps; restricted access."
  ],
  [
    "fam_school_announcements",
    "retain_reviewed",
    "Preserve eligible notices with original publication and expiry dates; never republish expired content."
  ],
  [
    "fam_school_content_audit",
    "restart_controlled",
    "The reviewed source catalog has no separate school content moderation audit table. Initialize the RU-only audit empty and record only new RU moderation actions; do not infer events from unrelated admin audits."
  ],
  [
    "fam_school_poll_votes",
    "retain_reviewed",
    "Preserve eligible votes, unique voter/poll and valid choice, original TTL; no voting identity exposure."
  ],
  [
    "fam_school_polls",
    "retain_reviewed",
    "Preserve eligible polls/options/closure timestamps; no reopening, reconcile referenced votes."
  ],
  [
    "fam_school_role_request_audit",
    "retain_reviewed",
    "Preserve necessary immutable review transitions and school links; original timestamps and limited access."
  ],
  [
    "fam_school_role_requests",
    "reconcile",
    "Map verified identity, preserve pending/terminal status and review history; revalidate privileges; no automatic grant."
  ],
  [
    "fam_schools",
    "retain_reviewed",
    "Public catalogue fields only (source ID, name and nullable city); verify source schema and ID links, reject duplicate IDs and do not infer school membership or roles from catalogue presence."
  ],
  [
    "fam_site_error_counts",
    "restart_controlled",
    "Regenerate allowlisted counters in target; no raw request logs; if retaining historical aggregate metrics, review separately with original TTL."
  ],
  [
    "fam_site_error_digest_tasks",
    "restart_controlled",
    "Start fresh after reconciling schedules; no active claims, retry tokens or duplicate jobs."
  ],
  [
    "fam_step_up_email_challenges",
    "reauthorize",
    "Invalidate old challenges and authorization windows; never copy codes/digests/counters as proof of identity."
  ],
  [
    "fam_submission_quotas",
    "reconcile",
    "Reconcile current window counts or keep submission blocked until old window expires; no rate-limit bypass; original expiry."
  ],
  [
    "fam_user_profiles",
    "reconcile",
    "Preserve UUID and verified school/role/active state only through independent old and new ownership proofs; minimize fields, review consent/basis, never import credentials."
  ]
];
export const MIGRATION_DISPOSITIONS=Object.freeze(['retain_reviewed','derive','reauthorize','reconcile','restart_controlled']);
export const RU_TABLE_MIGRATION_POLICY=Object.freeze(Object.fromEntries(rows.map(([table,disposition,required_review])=>[table,Object.freeze({disposition,required_review})])));
// RU-owned operational schema; this table has no legacy source and starts empty.
export const RU_SYSTEM_TABLE_POLICY=Object.freeze({
 fam_account_recovery_requests:Object.freeze({
  disposition:'restart_controlled',
  required_review:'RU-only manual recovery requests. Start empty; a ticket never proves ownership or links an account.',
 }),
 fam_auth_sessions:Object.freeze({
  disposition:'reauthorize',
  required_review:'RU-owned short-lived sessions must be issued after fresh authentication; never import old session identifiers, cookies or revocation state.',
 }),
 fam_school_bootstrap_seals:Object.freeze({
  disposition:'restart_controlled',
  required_review:'RU-owned provisioning seals are created transactionally for every imported school; never copy historical administrator grants or reopen first-admin provisioning.',
 }),
 fam_legal_decision_archive:Object.freeze({
  disposition:'restart_controlled',
  required_review:'RU-owned tamper-evident LEGAL advisory journal; do not import historical task payloads or decisions. New records are generated only by the RU runtime and remain advisory until separate human review.',
 }),
});
export function reviewRuTableInventory(tables){
 const fail=code=>({ok:false,code,live_cutover_authorized:false});
 if(!Array.isArray(tables)||tables.length!==RU_MIGRATION_TABLES.length||new Set(tables).size!==tables.length||tables.some(t=>typeof t!=='string'||!Object.hasOwn(RU_TABLE_MIGRATION_POLICY,t))||Object.keys(RU_TABLE_MIGRATION_POLICY).length!==RU_MIGRATION_TABLES.length||RU_MIGRATION_TABLES.some(t=>!Object.hasOwn(RU_TABLE_MIGRATION_POLICY,t)))return fail('TABLE_INVENTORY_UNCLASSIFIED');
 return Object.freeze({ok:true,code:'TABLE_DISPOSITION_PLAN_ONLY',live_cutover_authorized:false,tables:Object.freeze([...tables].sort().map(table=>Object.freeze({table,...RU_TABLE_MIGRATION_POLICY[table]})))});
}
