// Synthetic equivalents of role repository operations. The HTTP service performs
// the same email, school, reviewer and state checks as the normal application.
import { randomUUID } from 'node:crypto';

export function addPreviewRoles(repo) {
  const requests = new Map(), emails = new Map(), audit = [];
  const key = (issuer, subject) => issuer + '\0' + subject;
  const profile = subject => repo.profiles.get(subject);
  const byId = id => [...repo.profiles.values()].find(p => p.id === id);
  const admin = (id, school) => { const p=byId(id); return p?.active && p.role==='school_admin' && p.school_id===school; };
  const lookup = (issuer, subject) => issuer === 'https://synthetic.invalid' ? profile(subject) : null;
  const find = id => [...requests.values()].find(r => r.request_id === id);
  Object.assign(repo, {
    purgePreviewRoleData(issuer, subject, userId) {
      const k = key(issuer, subject);
      requests.delete(k); emails.delete(k);
      for (let i = audit.length - 1; i >= 0; i--)
        if (Object.values(audit[i]).includes(userId)) audit.splice(i, 1);
    },
    async isRoleEmailVerified({issuer,subject,emailDigest}) {
      const row=emails.get(key(issuer,subject)); return row?.emailDigest===emailDigest && row.verified===true;
    },
    async startRoleEmailVerification({issuer,subject,userId,emailDigest,codeDigest,currentSeconds,expiresSeconds}) {
      const k=key(issuer,subject), old=emails.get(k);
      if (old?.emailDigest===emailDigest && old.verified) return {ok:true,already_verified:true};
      const same=old && currentSeconds-old.window < 3600;
      if (same && currentSeconds-old.sent < 60) return {ok:false,code:'email_send_cooldown',retry_after_seconds:60-(currentSeconds-old.sent)};
      if (same && old.count >= 3) return {ok:false,code:'email_send_rate_limited'};
      emails.set(k,{userId,emailDigest,codeDigest,expiresSeconds,verified:false,attempts:0,
        window:same?old.window:currentSeconds,count:same?old.count+1:1,sent:currentSeconds});
      return {ok:true};
    },
    async clearRoleEmailChallenge({issuer,subject,codeDigest}) {
      const row=emails.get(key(issuer,subject)); if(row?.codeDigest===codeDigest) row.codeDigest=''; return true;
    },
    async verifyRoleEmailVerification({issuer,subject,userId,emailDigest,codeDigest,currentSeconds}) {
      const row=emails.get(key(issuer,subject));
      if(!row || row.userId!==userId || row.emailDigest!==emailDigest) return {ok:false,code:'invalid_verification_code'};
      if(row.verified) return {ok:true,verified:true};
      if(row.expiresSeconds<=currentSeconds) return {ok:false,code:'verification_code_expired'};
      if(row.attempts>=5) return {ok:false,code:'verification_code_locked'};
      if(!row.codeDigest || row.codeDigest!==codeDigest) {
        row.attempts++; return {ok:false,code:row.attempts>=5?'verification_code_locked':'invalid_verification_code'};
      }
      row.verified=true; row.codeDigest=''; return {ok:true,verified:true};
    },
    async createSchoolRoleRequest({issuer,subject,requested_role}) {
      const p=lookup(issuer,subject), k=key(issuer,subject), old=requests.get(k);
      if(!p?.active || p.role!=='student' || !['council_member','school_admin'].includes(requested_role))
        return {ok:false,code:'student_profile_required'};
      if(old && ['pending','reviewing'].includes(old.status)) return {ok:true,status:old.status,request_id:old.request_id,already_exists:true};
      const row={request_id:randomUUID(),user_id:p.id,school_id:p.school_id,issuer,subject,requested_role,
        status:'pending',created_at:new Date().toISOString(),review_started_by:null,review_started_at:null};
      requests.set(k,row); audit.push({action:'submitted',request_id:row.request_id});
      return {ok:true,status:'pending',request_id:row.request_id,already_exists:false};
    },
    async getSchoolRoleRequest(issuer,subject) {
      const r=requests.get(key(issuer,subject));
      if(!r) return null;
      const {request_id,school_id,requested_role,status,created_at,review_started_at,reviewed_at,review_note}=r;
      return {request_id,school_id,requested_role,status,created_at,review_started_at,reviewed_at,review_note};
    },
    async listPendingSchoolRoleRequests(school, after=null) {
      const {parseMessageCursor}=await import('../../app/backend/services/message-page-cursor.mjs');
      const cursor=after===null?null:parseMessageCursor(after);
      if(after!==null&&!cursor) throw Error('invalid cursor');
      return [...requests.values()].filter(r=>r.school_id===school&&['pending','reviewing'].includes(r.status))
        .map(r=>{const p=byId(r.user_id);return p?{...r,first_name:p.first_name,last_name:p.last_name,class_name:p.class_name,
          cursor_micros:String(BigInt(Date.parse(r.created_at))*1000n)}:null;}).filter(Boolean)
        .sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.request_id.localeCompare(b.request_id))
        .filter(r=>!cursor||BigInt(r.cursor_micros)>BigInt(cursor.micros)
          ||(r.cursor_micros===cursor.micros&&r.request_id>cursor.id)).slice(0,51);
    },
    async startSchoolRoleRequestReview(id,school,reviewer) {
      const r=find(id);
      if(!admin(reviewer,school)||!r||r.school_id!==school||r.user_id===reviewer||r.status!=='pending') return false;
      r.status='reviewing';r.review_started_by=reviewer;r.review_started_at=new Date().toISOString();
      audit.push({action:'review_started',request_id:id});return true;
    },
    async reviewSchoolRoleRequest(id,school,reviewer,decision,note='') {
      const r=find(id), p=r&&lookup(r.issuer,r.subject);
      if(!admin(reviewer,school)||!r||r.school_id!==school||r.user_id===reviewer||r.status!=='reviewing'
        ||r.review_started_by!==reviewer||!p?.active||p.id!==r.user_id||p.school_id!==school||p.role!=='student'
        ||!['approve','reject'].includes(decision)||!['council_member','school_admin'].includes(r.requested_role)
        ||typeof note!=='string'||note.length>240) return false;
      if(decision==='approve') p.role=r.requested_role;
      r.status=decision==='approve'?'approved':'rejected';r.reviewed_at=new Date().toISOString();r.review_note=note;
      audit.push({action:decision,request_id:id});return true;
    },
    async listSchoolRoleTargets(school,actor,after=null) {
      return [...repo.profiles.values()].filter(p=>p.active&&p.school_id===school&&p.id!==actor&&
        ['council_member','school_admin'].includes(p.role)&&(!after||p.id>after))
        .sort((a,b)=>a.id.localeCompare(b.id)).slice(0,101)
        .map(({id,role,first_name,last_name,class_name})=>({id,role,first_name,last_name,class_name}));
    },
    async revokeSchoolRole({schoolId,actorId,targetId}) {
      const p=byId(targetId);
      if(actorId===targetId||!admin(actorId,schoolId)) return {ok:false,code:'forbidden'};
      if(!p?.active||p.school_id!==schoolId) return {ok:false,code:'target_unavailable'};
      if(!['council_member','school_admin'].includes(p.role)) return {ok:false,code:'role_unavailable'};
      if(p.role==='school_admin'&&[...repo.profiles.values()].filter(x=>x.active&&x.school_id===schoolId&&x.role==='school_admin').length<=1)
        return {ok:false,code:'last_school_admin'};
      const previous=p.role;p.role='student';audit.push({action:'role_revoked',target_id:targetId});
      return {ok:true,target_id:targetId,previous_role:previous,role:'student'};
    },
  });
}
