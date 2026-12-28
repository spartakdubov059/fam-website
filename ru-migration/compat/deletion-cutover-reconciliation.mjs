import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonicalId = value => typeof value === 'string' && value === value.toLowerCase() && uuid.test(value);
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => ({ ok:false, code, live_cutover_authorized:false });

// Normalized, operator-reviewed synthetic inventory. No source connection or writes.
// A matching digest binds a decision to a row; it does not authenticate the reviewer.
export function reconcileDeletionCutover({ jobs, profiles, decisions } = {}) {
  if (![jobs,profiles,decisions].every(x => Array.isArray(x) && x.length <= 10000))
    return fail('DELETION_INVENTORY_REQUIRED');
  const users = new Map(), reviews = new Map(), seen = new Set(), targets = new Set();
  for (const p of profiles) {
    if (!canonicalId(p?.user_id) || typeof p.active !== 'boolean' || users.has(p.user_id))
      return fail('INVALID_DELETION_PROFILE');
    users.set(p.user_id,p);
  }
  for (const d of decisions) {
    if (!canonicalId(d?.job_id) || reviews.has(d.job_id)
        || !/^[a-f0-9]{64}$/.test(d.source_sha256 || '')
        || !['completed_verified','resume_with_new_lease'].includes(d.action))
      return fail('INVALID_DELETION_REVIEW');
    reviews.set(d.job_id,d);
  }
  const plan = [];
  for (const job of jobs) {
    if (!job || !canonicalId(job.id) || !canonicalId(job.user_id)
        || !['pending','processing','completed','failed'].includes(job.status)
        || seen.has(job.id) || targets.has(job.user_id))
      return fail('INVALID_DELETION_JOB');
    seen.add(job.id); targets.add(job.user_id);
    const profile = users.get(job.user_id), decision = reviews.get(job.id);
    // Only the normalized fields participate. Never copy old lease tokens.
    const digest = sha([job.id,job.user_id,job.status]);
    if (!profile || profile.active || !decision || decision.source_sha256 !== digest)
      return fail('DELETION_RECONCILIATION_REQUIRED');
    if ((job.status === 'completed') !== (decision.action === 'completed_verified'))
      return fail('DELETION_REVIEW_STATE_CONFLICT');
    plan.push({ job_id:job.id, user_id:job.user_id, action:decision.action });
  }
  if (reviews.size !== seen.size) return fail('UNMATCHED_DELETION_REVIEW');
  return { ok:true, plan:plan.sort((a,b)=>a.job_id.localeCompare(b.job_id)), live_cutover_authorized:false };
}
export function deletionJobDigest({id,user_id,status}) { return sha([id,user_id,status]); }
