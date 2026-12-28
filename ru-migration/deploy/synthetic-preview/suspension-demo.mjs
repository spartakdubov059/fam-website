// Ephemeral repository methods for the same suspension and step-up HTTP handlers used by the app.
import { randomUUID } from 'node:crypto';

export function addPreviewSuspensions(repo) {
  const suspensions = new Map(), challenges = new Map();
  const byId = id => [...repo.profiles.values()].find(p => p.id === id);
  const admin = (id, school) => { const p = byId(id); return p?.active && p.role === 'school_admin' && p.school_id === school; };
  const target = (id, school) => { const p = byId(id); return p?.active && p.school_id === school && ['student','council_member'].includes(p.role) ? p : null; };
  const active = (school, id) => {
    const row = suspensions.get(id);
    return row?.school_id === school && row.status === 'active' && Date.parse(row.expires_at) > Date.now() ? row : null;
  };
  Object.assign(repo, {
    purgePreviewSuspensionData(issuer, subject, userId) {
      suspensions.delete(userId); challenges.delete(issuer + ':' + subject);
    },
    async getActiveAccountSuspension(school, id) {
      const row = active(school, id);
      return row ? { reason: row.reason, duration_hours: row.duration_hours, expires_at: row.expires_at } : null;
    },
    async listActiveAccountSuspensions(school) {
      return [...suspensions.values()].filter(r => active(school, r.target_id))
        .sort((a,b) => a.expires_at.localeCompare(b.expires_at)).slice(0,100);
    },
    async listSuspensionTargets(school, actor, after = null) {
      return [...repo.profiles.values()].filter(p => p.id !== actor && target(p.id, school) && (!after || p.id > after))
        .sort((a,b) => a.id.localeCompare(b.id)).slice(0,101)
        .map(({id,role,first_name,last_name,class_name}) => ({id,role,first_name,last_name,class_name}));
    },
    async issueAccountSuspension({ schoolId, targetId, actorId, durationHours, reason }) {
      if (!admin(actorId, schoolId) || actorId === targetId) return { ok:false, code:'forbidden' };
      const p = target(targetId, schoolId);
      if (!p) return { ok:false, code:'target_unavailable' };
      if (![24,72,168].includes(durationHours) || typeof reason !== 'string' || reason.length < 15 || reason.length > 400)
        return { ok:false, code:'invalid_suspension' };
      if (active(schoolId, targetId)) return { ok:false, code:'already_suspended' };
      const now = Date.now(), row = { suspension_id: randomUUID(), school_id:schoolId, target_id:targetId,
        target_role:p.role, duration_hours:durationHours, reason, status:'active',
        created_at:new Date(now).toISOString(), expires_at:new Date(now + durationHours * 3600000).toISOString() };
      suspensions.set(targetId, row); return { ok:true, suspension:row };
    },
    async liftAccountSuspension({ schoolId, targetId, actorId }) {
      if (!admin(actorId, schoolId) || !target(targetId, schoolId)) return false;
      const row = active(schoolId, targetId);
      if (!row) return false;
      row.status = 'lifted'; return true;
    },
    async startStepUpEmailChallenge({ issuer, subject, emailDigest, codeDigest, currentSeconds, expiresSeconds }) {
      const key = issuer + ':' + subject, old = challenges.get(key);
      if (old?.codeDigest && old.expiresSeconds > currentSeconds) return { ok:false, code:'verification_code_already_sent' };
      if (old && currentSeconds - old.windowStart < 3600 && currentSeconds - old.sent < 60)
        return { ok:false, code:'email_send_cooldown', retry_after_seconds:60-(currentSeconds-old.sent) };
      const same = old && currentSeconds - old.windowStart < 3600;
      if (same && old.count >= 3) return { ok:false, code:'email_send_rate_limited' };
      challenges.set(key, { emailDigest, codeDigest, issued:currentSeconds, expiresSeconds, attempts:0,
        windowStart:same ? old.windowStart : currentSeconds, count:same ? old.count+1 : 1, sent:currentSeconds });
      return { ok:true };
    },
    async clearStepUpEmailChallenge({ issuer, subject, codeDigest }) {
      const row = challenges.get(issuer + ':' + subject);
      if (row?.codeDigest === codeDigest) row.codeDigest = '';
      return true;
    },
    async verifyStepUpEmailChallenge({ issuer, subject, emailDigest, codeDigest, currentSeconds }) {
      const row = challenges.get(issuer + ':' + subject);
      if (!row || row.emailDigest !== emailDigest || !row.codeDigest || row.expiresSeconds <= currentSeconds)
        return { ok:false, code:'verification_code_expired' };
      if (row.attempts >= 5) return { ok:false, code:'verification_code_locked' };
      if (row.codeDigest !== codeDigest) { row.attempts++; return { ok:false, code:'invalid_verification_code' }; }
      row.codeDigest = ''; return { ok:true, issued_seconds:row.issued, confirmed_at:currentSeconds };
    },
  });
}
