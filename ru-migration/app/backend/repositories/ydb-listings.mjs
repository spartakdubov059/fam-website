Warning: truncated output (original token count: 45439)
Total output lines: 2627

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Uint32, Uint64 } from '@ydbjs/value/primitive';
import { sanitizeSafetyEvidenceExcerpt } from '../policies/safety-signal.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function consumeSubmissionQuota(tx, userId, action, limit, windowMs = 3_600_000) {
  if (![60_000, 3_600_000].includes(windowMs)) throw new TypeError('unsupported submission quota window');
  const rows = windowMs === 60_000
    ? await tx`SELECT window_start, submission_count FROM fam_submission_quotas
        WHERE user_id = ${userId} AND action = ${action}
          AND window_start > CurrentUtcTimestamp() - Interval('PT1M')
        ORDER BY window_start ASC;`
    : await tx`SELECT window_start, submission_count FROM fam_submission_quotas
        WHERE user_id = ${userId} AND action = ${action}
          AND window_start > CurrentUtcTimestamp() - Interval('PT1H')
        ORDER BY window_start ASC;`;
  const activeRows = rows?.[0] ?? [];
  let current = 0;
  let earliestWindowStart = null;
  for (const row of activeRows) {
    const count = Number(row?.submission_count);
    if (!Number.isSafeInteger(count) || count < 0) return false;
    current += count;
    const timestamp = row.window_start instanceof Date ? row.window_start.getTime()
      : typeof row.window_start === 'string' ? Date.parse(row.window_start) : NaN;
    if (!Number.isFinite(timestamp)) throw new Error('invalid submission quota timestamp');
    if (!earliestWindowStart || timestamp < earliestWindowStart.timestamp) {
      earliestWindowStart = { value: row.window_start, timestamp };
    }
  }
  if (!Number.isSafeInteger(current) || current >= limit) return false;
  if (earliestWindowStart) {
    // Keep the message counter alive until a full quiet minute has elapsed,
    // matching the source message_limits behavior. For hourly quotas, preserve
    // the earliest active start so folding old buckets cannot reset the limit.
    await tx`DELETE FROM fam_submission_quotas WHERE user_id = ${userId} AND action = ${action};`;
    if (windowMs === 60_000) {
      await tx`UPSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
        VALUES (${userId}, ${action}, CurrentUtcTimestamp(), Unwrap(CAST(${current + 1} AS Uint32)));`;
    } else {
      const start = earliestWindowStart.value instanceof Date
        ? earliestWindowStart.value.toISOString() : earliestWindowStart.value;
      await tx`UPSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
        VALUES (${userId}, ${action}, Unwrap(CAST(${start} AS Timestamp)), Unwrap(CAST(${current + 1} AS Uint32)));`;
    }
  } else {
    await tx`UPSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
      VALUES (${userId}, ${action}, CurrentUtcTimestamp(), Unwrap(CAST(1 AS Uint32)));`;
  }
  return true;
}

async function messageContextIsValid(tx, { sender_id, receiver_id, school_id, listing_id = '' }) {
  const participants = await tx`SELECT user_id, school_id, active FROM fam_user_profiles
    WHERE (user_id = ${sender_id} OR user_id = ${receiver_id}) LIMIT 2;`;
  const byId = new Map((participants?.[0] ?? []).map(row => [row.user_id, row]));
  for (const id of [sender_id, receiver_id]) {
    const profile = byId.get(id);
    if (!profile || profile.school_id !== school_id || profile.active !== true) return false;
  }
  if (listing_id) {
    const listings = await tx`SELECT user_id, school_id FROM fam_listings WHERE id = ${listing_id} LIMIT 1;`;
    const listing = listings?.[0]?.[0];
    if (!listing || listing.school_id !== school_id || ![sender_id, receiver_id].includes(listing.user_id)) return false;
  }
  return true;
}

const isIsoDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const isHourlyHalfHourSlot = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):30$/.test(value)) return false;
  const date = new Date(`${value}:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16) === value;
};

// The caller owns the connection and injects a @ydbjs/query tagged client.
// Dynamic values are bound by the SDK, never concatenated into YQL.
export function createYdbListingsRepository(sql) {
  if (typeof sql !== 'function') throw new TypeError('YDB query client is required');
  return {
    async bootstrapInitialSchoolAdmin({ issuer, subject, userId, schoolId, firstName, lastName }) {
      if (issuer !== 'https://login.yandex.ru' || typeof subject !== 'string' || !/^\d{1,32}$/.test(subject)
          || !UUID.test(userId) || !['lyceum_3', 'gymnasium_4'].includes(schoolId)
          || typeof firstName !== 'string' || firstName.trim() !== firstName || firstName.length < 1 || firstName.length > 80
          || typeof lastName !== 'string' || lastName.trim() !== lastName || lastName.length < 1 || lastName.length > 80) {
        throw new TypeError('invalid initial school admin bootstrap');
      }
      return sql.begin(async tx => {
        const markerRows = await tx`SELECT school_id FROM fam_initial_school_admin_bootstrap WHERE school_id = ${schoolId} LIMIT 1;`;
        if (markerRows?.[0]?.length) return { ok: false, code: 'already_bootstrapped' };
        const identityRows = await tx`SELECT user_id FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        if (identityRows?.[0]?.length) return { ok: false, code: 'identity_exists' };
        const adminRows = await tx`SELECT user_id FROM fam_user_profiles
          WHERE school_id = ${schoolId} AND role = 'school_admin' AND active = true LIMIT 1;`;
        if (adminRows?.[0]?.length) return { ok: false, code: 'admin_exists' };
        await tx`INSERT INTO fam_user_profiles
          (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, city, avatar_url)
          VALUES (${issuer}, ${subject}, ${userId}, ${schoolId}, 'school_admin', true, ${firstName}, ${lastName}, '', '', '');`;
        await tx`INSERT INTO fam_initial_school_admin_bootstrap (school_id, user_id, provisioned_at)
          VALUES (${schoolId}, ${userId}, CurrentUtcTimestamp());`;
        await tx`INSERT INTO fam_school_admin_audit
          (event_id, school_id, actor_id, target_id, action, previous_role, created_at)
          VALUES (${randomUUID()}, ${schoolId}, ${userId}, ${userId}, 'initial_admin_bootstrap', 'none', CurrentUtcTimestamp());`;
        return { ok: true, user_id: userId };
      });
    },
    async updateOwnProfileIdentity(issuer, subject, fields) {
      if (!issuer || !subject || !fields || typeof fields.first_name !== 'string' || typeof fields.last_name !== 'string'
          || typeof fields.class_name !== 'string' || !['student', 'school_staff', 'parent'].includes(fields.person_type)
          || typeof fields.staff_position !== 'string') {
        throw new TypeError('invalid profile identity update');
      }
      return sql.begin(async tx => {
        const rows = await tx`SELECT user_id, active, person_type, staff_position, staff_verification_status
          FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (!current?.active || !current.user_id) return null;
        const staffPosition = fields.person_type === 'school_staff' ? fields.staff_position : '';
        const verificationStatus = fields.person_type !== 'school_staff' ? 'not_required'
          : current.person_type !== 'school_staff' || current.staff_position !== staffPosition ? 'pending'
            : current.staff_verification_status;
        const className = fields.person_type === 'student' ? fields.class_name : '';
        await tx`UPDATE fam_user_profiles SET first_name = ${fields.first_name}, last_name = ${fields.last_name},
            class_name = ${className}, person_type = ${fields.person_type}, staff_position = ${staffPosition},
            staff_verification_status = ${verificationStatus}
          WHERE issuer = ${issuer} AND subject = ${subject} AND user_id = ${current.user_id} AND active = true;`;
        const updated = await tx`SELECT user_id AS id, school_id, role, first_name, last_name, class_name, city, avatar_url,
            person_type, staff_position, staff_verification_status
          FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        return updated?.[0]?.[0] ?? null;
      });
    },

    async createSchoolRoleRequest({ issuer, subject, requested_role }) {
      if (!issuer || !subject || !['council_member', 'school_admin'].includes(requested_role)) throw new TypeError('invalid school role request');
      const requestId = randomUUID();
      return sql.begin(async tx => {
        const profiles = await tx`SELECT user_id, school_id, role, active FROM fam_user_profiles
          WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const profile = profiles?.[0]?.[0];
        if (!profile || !profile.active || profile.role !== 'student' || !profile.school_id) return { ok: false, code: 'student_profile_required' };
        const requests = await tx`SELECT request_id, status FROM fam_school_role_requests
          WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const prior = requests?.[0]?.[0];
        if (prior && ['pending', 'reviewing'].includes(prior.status)) return { ok: true, status: prior.status, request_id: prior.request_id, already_exists: true };
        await tx`UPSERT INTO fam_school_role_requests
          (issuer, subject, request_id, user_id, school_id, requested_role, status, review_started_by, review_started_at, reviewed_by, reviewed_at, review_note, created_at)
          VALUES (${issuer}, ${subject}, ${requestId}, ${profile.user_id}, ${profile.school_id}, ${requested_role}, 'pending', NULL, NULL, NULL, NULL, NULL, CurrentUtcTimestamp());`;
        await tx`INSERT INTO fam_school_role_request_audit
          (event_id, request_id, school_id, actor_id, requested_role, action, status, created_at)
          VALUES (${randomUUID()}, ${requestId}, ${profile.school_id}, ${profile.user_id}, ${requested_role}, 'submitted', 'pending', CurrentUtcTimestamp());`;
        return { ok: true, status: 'pending', request_id: requestId, already_exists: false };
      });
    },

    async isRoleEmailVerified({ issuer, subject, emailDigest }) {
      if (!issuer || !subject || !/^[a-f0-9]{64}$/i.test(emailDigest || '')) throw new TypeError('invalid role email verification lookup');
      const statement = sql`SELECT email_digest, verified_seconds FROM fam_role_email_verifications
        WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
      if (typeof statement?.on === 'function') statement.on('error', () => {});
      const row = (await statement)?.[0]?.[0];
      return row?.email_digest === emailDigest && Number(row.verified_seconds) > 0;
    },

    async startStepUpEmailChallenge({ issuer, subject, emailDigest, codeDigest, currentSeconds, expiresSeconds }) {
      if (!issuer || !subject || !/^[a-f0-9]{64}$/i.test(emailDigest || '')
          || !/^[a-f0-9]{64}$/i.test(codeDigest || '') || !Number.isSafeInteger(currentSeconds)
          || !Number.isSafeInteger(expiresSeconds) || expiresSeconds <= currentSeconds) throw new TypeError('invalid step-up email challenge');
      return sql.begin(async tx => {
        const rows = await tx`SELECT window_started_seconds, send_count, sent_seconds, expires_seconds, code_digest, confirmed_seconds
          FROM fam_step_up_email_challenges WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        const windowStart = Number(current?.window_started_seconds ?? 0);
        const sendCount = Number(current?.send_count ?? 0);
        const sentSeconds = Number(current?.sent_seconds ?? 0);
        const expiresSecondsCurrent = Number(current?.expires_seconds ?? 0);
        const sameWindow = windowStart > 0 && currentSeconds >= windowStart && currentSeconds - windowStart < 3600;
        // `confirmed_seconds` records that the one-time code was consumed; it
        // must remain set. A new challenge resets it only when the old code
        // expires, below.
        if (current?.code_digest && expiresSecondsCurrent > currentSeconds) {
          return { ok: false, code: 'verification_code_already_sent' };
        }
        if (sameWindow && sentSeconds > 0 && currentSeconds - sentSeconds < 60) {
          return { ok: false, code: 'email_send_cooldown', retry_after_seconds: 60 - (currentSeconds - sentSeconds) };
        }
        if (sameWindow && sendCount >= 3) return { ok: false, code: 'email_send_rate_limited' };
        const nextWindowStart = sameWindow ? windowStart : currentSeconds;
        const nextSendCount = sameWindow ? sendCount + 1 : 1;
        await tx`UPSERT INTO fam_step_up_email_challenges
          (issuer, subject, email_digest, code_digest, issued_seconds, expires_seconds, attempt_count,
           window_started_seconds, send_count, sent_seconds, confirmed_seconds)
          VALUES (${issuer}, ${subject}, ${emailDigest}, ${codeDigest}, ${new Uint64(BigInt(currentSeconds))},
            ${new Uint64(BigInt(expiresSeconds))}, ${new Uint32(0)}, ${new Uint64(BigInt(nextWindowStart))},
            ${new Uint32(nextSendCount)}, ${new Uint64(BigInt(currentSeconds))}, ${new Uint64(0n)});`;
        return { ok: true };
      });
    },

    async clearStepUpEmailChallenge({ issuer, subject, codeDigest }) {
      if (!issuer || !subject || !/^[a-f0-9]{64}$/i.test(codeDigest || '')) throw new TypeError('invalid step-up email cleanup');
      await sql`UPDATE fam_step_up_email_challenges SET code_digest = '', expires_seconds = 0, attempt_count = 0
        WHERE issuer = ${issuer} AND subject = ${subject} AND code_digest = ${codeDigest} AND confirmed_seconds = 0;`;
      return true;
    },

    async verifyStepUpEmailChallenge({ issuer, subject, emailDigest, codeDigest, currentSeconds }) {
      if (!issuer || !subject || !/^[a-f0-9]{64}$/i.test(emailDigest || '')
          || !/^[a-f0-9]{64}$/i.test(codeDigest || '') || !Number.isSafeInteger(currentSeconds)) throw new TypeError('invalid step-up email verification');
      return sql.begin(async tx => {
        const rows = await tx`SELECT email_digest, code_digest, expires_seconds, attempt_count, confirmed_seconds, issued_seconds
          FROM fam_step_up_email_challenges WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (!current || current.email_digest !== emailDigest || !current.code_digest) return { ok: false, code: 'invalid_verification_code' };
        if (Number(current.issued_seconds) > currentSeconds) return { ok: false, code: 'invalid_verification_code' };
        if (Number(current.confirmed_seconds) > 0) return { ok: false, code: 'verification_code_used' };
        if (Number(current.expires_seconds) <= currentSeconds) {
          await tx`UPDATE fam_step_up_email_challenges SET code_digest = '', attempt_count = 0
            WHERE issuer = ${issuer} AND subject = ${subject} AND email_digest = ${emailDigest}
              AND code_digest = ${current.code_digest} AND confirmed_seconds = 0;`;
          return { ok: false, code: 'verification_code_expired' };
        }
        const attempts = Number(current.attempt_count ?? 0);
        if (attempts >= 5) return { ok: false, code: 'verification_code_locked' };
        const expected = Buffer.from(String(current.code_digest), 'hex');
        const provided = Buffer.from(codeDigest, 'hex');
        if (expected.length !== 32 || !timingSafeEqual(expected, provided)) {
          const nextAttempts = attempts + 1;
          if (nextAttempts >= 5) {
            await tx`UPDATE fam_step_up_email_challenges SET attempt_count = ${new Uint32(nextAttempts)}, code_digest = ''
              WHERE issuer = ${issuer} AND subject = ${subject} AND email_digest = ${emailDigest}
                AND code_digest = ${current.code_digest} AND confirmed_seconds = 0;`;
          } else {
            await tx`UPDATE fam_step_up_email_challenges SET attempt_count = ${new Uint32(nextAttempts)}
              WHERE issuer = ${issuer} AND subject = ${subject} AND email_digest = ${emailDigest}
                AND code_digest = ${current.code_digest} AND confirmed_seconds = 0;`;
          }
          return { ok: false, code: nextAttempts >= 5 ? 'verification_code_locked' : 'invalid_verification_code' };
        }
        await tx`UPDATE fam_step_up_email_challenges SET code_digest = '', confirmed_seconds = ${new Uint64(BigInt(currentSeconds))}
          WHERE issuer = ${issuer} AND subject = ${subject} AND email_digest = ${emailDigest}
            AND code_digest = ${current.code_digest} AND issued_seconds = ${new Uint64(BigInt(Number(current.issued_seconds)))}
            AND expires_seconds > ${new Uint64(BigInt(currentSeconds))}
            AND confirmed_seconds = 0;`;
        const confirmed = await tx`SELECT confirmed_seconds FROM fam_step_up_email_challenges
          WHERE issuer = ${issuer} AND subject = ${subject} AND email_digest = ${emailDigest} LIMIT 1;`;
        const confirmedAt = Number(confirmed?.[0]?.[0]?.confirmed_seconds ?? 0);
        return confirmedAt === currentSeconds ? { ok: true, confirmed_at: confirmedAt, issued_seconds: Number(current.issued_seconds) }
          : { ok: false, code: 'invalid_verification_code' };
      });
    },

    async startRoleEmailVerification({ issuer, subject, userId, emailDigest, codeDigest, currentSeconds, expiresSeconds }) {
      if (!issuer || !subject || !userId || !/^[a-f0-9]{64}$/i.test(emailDigest || '')
          || !/^[a-f0-9]{64}$/i.test(codeDigest || '') || !Number.isSafeInteger(currentSeconds)
          || !Number.isSafeInteger(expiresSeconds) || expiresSeconds <= currentSeconds) throw new TypeError('invalid role email verification challenge');
      return sql.begin(async tx => {
        const rows = await tx`SELECT email_digest, window_started_seconds, send_count, sent_seconds, verified_seconds
          FROM fam_role_email_verifications WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (current?.email_digest === emailDigest && Number(current.verified_seconds) > 0) return { ok: true, already_verified: true };
        const windowStart = Number(current?.window_started_seconds ?? 0);
        const sendCount = Number(current?.send_count ?? 0);
        const sentSeconds = Number(current?.sent_seconds ?? 0);
        const sameWindow = windowStart > 0 && currentSeconds >= windowStart && currentSeconds - windowStart < 3600;
        if (sameWindow && sentSeconds > 0 && currentSeconds - sentSeconds < 60) {
          return { ok: false, code: 'email_send_cooldown', retry_after_seconds: 60 - (currentSeconds - sentSeconds) };
        }
        if (sameWindow && sendCount >= 3) return { ok: false, code: 'email_send_rate_limited' };
        const nextWindowStart = sameWindow ? windowStart : currentSeconds;
        const nextSendCount = sameWindow ? sendCount + 1 : 1;
        await tx`UPSERT INTO fam_role_email_verifications
          (issuer, subject, user_id, email_digest, code_digest, issued_seconds, expires_seconds,
           attempt_count, window_started_seconds, send_count, sent_seconds, verified_seconds)
          VALUES (${issuer}, ${subject}, ${userId}, ${emailDigest}, ${codeDigest}, ${new Uint64(BigInt(currentSeconds))}, ${new Uint64(BigInt(expiresSeconds))},
            ${new Uint32(0)}, ${new Uint64(BigInt(nextWindowStart))}, ${new Uint32(nextSendCount)}, ${new Uint64(BigInt(currentSeconds))}, ${new Uint64(0n)});`;
        return …35439 tokens truncated…sync getAgentDailyDigestMetrics() {
      const count = async statement => Number((await statement)?.[0]?.[0]?.count ?? 0);
      const [activeListings, newListings, pendingIdeas, queuedTasks, completedTasks, blockedTasks, failedTasks] = await Promise.all([
        count(sql`SELECT COUNT(*) AS count FROM fam_listings WHERE status = 'active';`),
        count(sql`SELECT COUNT(*) AS count FROM fam_listings WHERE created_at >= CurrentUtcTimestamp() - Interval('PT24H');`),
        count(sql`SELECT COUNT(*) AS count FROM fam_agent_ideas WHERE status = 'pending';`),
        count(sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status = 'queued';`),
        count(sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status = 'completed' AND generated_at >= CurrentUtcTimestamp() - Interval('PT24H');`),
        count(sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status = 'blocked' AND updated_at >= CurrentUtcTimestamp() - Interval('PT24H');`),
        count(sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status = 'failed' AND updated_at >= CurrentUtcTimestamp() - Interval('PT24H');`),
      ]);
      return { active_listings: activeListings, new_listings_24h: newListings, pending_ideas: pendingIdeas,
        queued_tasks: queuedTasks, completed_tasks_24h: completedTasks, blocked_tasks_24h: blockedTasks, failed_tasks_24h: failedTasks };
    },

    async getRuBackgroundQueueHealth(now = Date.now) {
      if (typeof now !== 'function') throw new TypeError('invalid background queue clock');
      const count = async statement => {
        const value = Number((await statement)?.[0]?.[0]?.count ?? 0);
        if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('invalid background queue count');
        return value;
      };
      const readQueue = async (statusesQuery, expiredQuery, failuresQuery, oldestQuery) => {
        const [statusRows, expiredLeases, recentFailures, oldestQueued] = await Promise.all([
          statusesQuery, count(expiredQuery), count(failuresQuery), oldestQuery,
        ]);
        const statuses = { queued: 0, claimed: 0, completed: 0, blocked: 0, failed: 0 };
        for (const row of statusRows?.[0] ?? []) {
          if (!Object.hasOwn(statuses, row.status)) throw new TypeError('invalid background queue status');
          const value = Number(row.count);
          if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('invalid background queue status count');
          statuses[row.status] = value;
        }
        const oldest = oldestQueued?.[0]?.[0]?.oldest_queued_at;
        const oldestMs = oldest instanceof Date ? oldest.getTime() : typeof oldest === 'string' ? Date.parse(oldest) : NaN;
        const currentTime = Number(now());
        if (!Number.isFinite(currentTime)) throw new TypeError('invalid background queue health clock value');
        const oldestAgeMinutes = Number.isFinite(oldestMs) ? Math.max(0, Math.floor((currentTime - oldestMs) / 60_000)) : 0;
        return { statuses, expired_leases: expiredLeases, failed_or_blocked_24h: recentFailures,
          oldest_queued_age_minutes: oldestAgeMinutes };
      };
      const [dailyReports, siteErrorDigests] = await Promise.all([
        readQueue(sql`SELECT status, COUNT(*) AS count FROM fam_agent_daily_digest_tasks GROUP BY status;`,
          sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status = 'claimed' AND lease_expires_at <= CurrentUtcTimestamp();`,
          sql`SELECT COUNT(*) AS count FROM fam_agent_daily_digest_tasks WHERE status IN ('failed', 'blocked') AND updated_at >= CurrentUtcTimestamp() - Interval('PT24H');`,
          sql`SELECT MIN(available_at) AS oldest_queued_at FROM fam_agent_daily_digest_tasks WHERE status = 'queued';`),
        readQueue(sql`SELECT status, COUNT(*) AS count FROM fam_site_error_digest_tasks GROUP BY status;`,
          sql`SELECT COUNT(*) AS count FROM fam_site_error_digest_tasks WHERE status = 'claimed' AND lease_expires_at <= CurrentUtcTimestamp();`,
          sql`SELECT COUNT(*) AS count FROM fam_site_error_digest_tasks WHERE status IN ('failed', 'blocked') AND updated_at >= CurrentUtcTimestamp() - Interval('PT24H');`,
          sql`SELECT MIN(available_at) AS oldest_queued_at FROM fam_site_error_digest_tasks WHERE status = 'queued';`),
      ]);
      return { checked_at: new Date(Number(now())).toISOString(), queues: { daily_reports: dailyReports,
        site_error_digests: siteErrorDigests }, content_read: false };
    },

    async completeAgentDailyDigestTask({ reportDate, claimToken, metrics, summary }) {
      const keys = ['active_listings', 'new_listings_24h', 'pending_ideas', 'queued_tasks', 'completed_tasks_24h', 'blocked_tasks_24h', 'failed_tasks_24h'];
      if (!isIsoDate(reportDate) || !UUID.test(claimToken || '')
          || !metrics || keys.some(key => !Number.isSafeInteger(metrics[key]) || metrics[key] < 0)
          || typeof summary !== 'string' || summary.length > 1000) throw new TypeError('invalid agent digest result');
      return sql.begin(async tx => {
        const rows = await tx`SELECT status, claim_token,
            lease_expires_at > CurrentUtcTimestamp() AS lease_valid
          FROM fam_agent_daily_digest_tasks WHERE report_date = ${reportDate} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (current?.status !== 'claimed' || current.claim_token !== claimToken || current.lease_valid !== true) return false;
        await tx`UPDATE fam_agent_daily_digest_tasks SET status = Unwrap(CAST('completed' AS Utf8)), generated_at = CurrentUtcTimestamp(),
            metrics_json = ${JSON.stringify(metrics)}, summary = ${summary}, claimed_by = CAST(NULL AS Utf8?), claim_token = CAST(NULL AS Utf8?),
            lease_expires_at = CAST(NULL AS Timestamp?), updated_at = CurrentUtcTimestamp()
          WHERE report_date = ${reportDate};`;
        return true;
      });
    },

    async retryAgentDailyDigestTask({ reportDate, claimToken, errorCode = 'digest_failed' }) {
      if (!isIsoDate(reportDate) || !UUID.test(claimToken || '')
          || !['digest_failed', 'database_unavailable', 'invalid_metrics'].includes(errorCode)) throw new TypeError('invalid agent digest retry');
      return sql.begin(async tx => {
        const rows = await tx`SELECT status, claim_token,
            lease_expires_at > CurrentUtcTimestamp() AS lease_valid
          FROM fam_agent_daily_digest_tasks WHERE report_date = ${reportDate} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (current?.status !== 'claimed' || current.claim_token !== claimToken || current.lease_valid !== true) return false;
        await tx`UPDATE fam_agent_daily_digest_tasks SET status = Unwrap(CAST('failed' AS Utf8)), available_at = CurrentUtcTimestamp() + Interval('PT5M'),
            last_error_code = ${errorCode}, claimed_by = CAST(NULL AS Utf8?), claim_token = CAST(NULL AS Utf8?),
            lease_expires_at = CAST(NULL AS Timestamp?),
            updated_at = CurrentUtcTimestamp()
          WHERE report_date = ${reportDate};`;
        return true;
      });
    },

    async enqueueSiteErrorDigestTask(digestSlot) {
      if (!isHourlyHalfHourSlot(digestSlot)) throw new TypeError('invalid site error digest slot');
      return sql.begin(async tx => {
        const prior = await tx`SELECT status, attempt_count FROM fam_site_error_digest_tasks
          WHERE digest_slot = ${digestSlot} LIMIT 1;`;
        if (prior?.[0]?.length) return { created: false, status: prior[0][0].status };
        await tx`INSERT INTO fam_site_error_digest_tasks
          (digest_slot, status, attempt_count, max_attempts, available_at, claimed_by, claim_token, lease_expires_at,
            generated_at, metrics_json, summary, last_error_code, created_at, updated_at)
          VALUES (${digestSlot}, 'queued', Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(3 AS Uint32)), CurrentUtcTimestamp(),
            NULL, NULL, NULL, NULL, NULL, NULL, NULL, CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
        return { created: true, status: 'queued' };
      });
    },

    async claimSiteErrorDigestTask(workerId) {
      if (typeof workerId !== 'string' || !workerId.trim() || workerId.length > 80) {
        throw new TypeError('invalid site error digest claim');
      }
      return sql.begin(async tx => {
        const candidates = await tx`SELECT digest_slot, status, attempt_count, max_attempts,
            CASE WHEN available_at <= CurrentUtcTimestamp() THEN true ELSE false END AS available,
            CASE WHEN lease_expires_at IS NULL OR lease_expires_at <= CurrentUtcTimestamp() THEN true ELSE false END AS lease_expired
          FROM fam_site_error_digest_tasks WHERE attempt_count < max_attempts
            AND ((status IN ('queued', 'failed') AND available_at <= CurrentUtcTimestamp())
              OR (status = 'claimed' AND lease_expires_at <= CurrentUtcTimestamp()))
          ORDER BY digest_slot ASC LIMIT 1;`;
        const task = candidates?.[0]?.[0];
        if (!task) return null;
        if (!isHourlyHalfHourSlot(task.digest_slot)) throw new Error('invalid stored site error digest slot');
        const due = task.available === true && ['queued', 'failed'].includes(task.status)
          || task.status === 'claimed' && task.lease_expired === true;
        if (!due) return null;
        const claimToken = randomUUID();
        await tx`UPDATE fam_site_error_digest_tasks SET status = Unwrap(CAST('claimed' AS Utf8)),
            attempt_count = Unwrap(CAST(Unwrap(CAST(attempt_count AS Uint32)) + Unwrap(CAST(1 AS Uint32)) AS Uint32)),
            claimed_by = ${workerId}, claim_token = ${claimToken}, lease_expires_at = CurrentUtcTimestamp() + Interval('PT2M'),
            last_error_code = CAST(NULL AS Utf8?), updated_at = CurrentUtcTimestamp()
          WHERE digest_slot = ${task.digest_slot};`;
        return { digest_slot: task.digest_slot, claim_token: claimToken };
      });
    },

    async getSiteErrorDigestMetrics() {
      const statement = sql`SELECT event_code, page_area, event_count,
          CASE WHEN hour_bucket >= CurrentUtcTimestamp() - Interval('PT1H') THEN true ELSE false END AS last_hour
        FROM fam_site_error_counts WHERE hour_bucket >= CurrentUtcTimestamp() - Interval('PT24H')
        ORDER BY hour_bucket DESC LIMIT 1000;`;
      if (typeof statement?.on === 'function') statement.on('error', () => {});
      const rows = (await statement)?.[0] ?? [];
      let total = 0; let lastHour = 0;
      const grouped = new Map();
      for (const row of rows) {
        const occurrences = Number(row.event_count);
        if (!Number.isSafeInteger(occurrences) || occurrences < 0) throw new Error('invalid site error counter');
        total += occurrences;
        if (row.last_hour === true) lastHour += occurrences;
        const key = `${row.event_code}/${row.page_area}`;
        const prior = grouped.get(key);
        grouped.set(key, { event_code: row.event_code, page_area: row.page_area, occurrences: (prior?.occurrences ?? 0) + occurrences });
      }
      const events = [...grouped.values()].sort((a, b) => b.occurrences - a.occurrences
        || a.event_code.localeCompare(b.event_code) || a.page_area.localeCompare(b.page_area)).slice(0, 6);
      return { total_events_24h: total, events_last_hour: lastHour, events };
    },

    async getLatestSiteErrorDigest() {
      const statement = sql`SELECT digest_slot, generated_at, metrics_json, summary FROM fam_site_error_digest_tasks
        WHERE status = 'completed' ORDER BY digest_slot DESC LIMIT 1;`;
      if (typeof statement?.on === 'function') statement.on('error', () => {});
      const row = (await statement)?.[0]?.[0];
      if (!row || !isHourlyHalfHourSlot(row.digest_slot) || typeof row.summary !== 'string' || row.summary.length > 1000) return null;
      let metrics;
      try { metrics = JSON.parse(row.metrics_json); } catch { return null; }
      if (!Number.isSafeInteger(metrics?.total_events_24h) || metrics.total_events_24h < 0
          || !Number.isSafeInteger(metrics?.events_last_hour) || metrics.events_last_hour < 0
          || !Array.isArray(metrics.events) || metrics.events.length > 6
          || metrics.events.some(event => typeof event.event_code !== 'string' || typeof event.page_area !== 'string'
            || !Number.isSafeInteger(event.occurrences) || event.occurrences < 0)) return null;
      return { digest_slot: row.digest_slot, generated_at: row.generated_at, summary: row.summary, metrics };
    },

    async completeSiteErrorDigestTask({ digestSlot, claimToken, metrics, summary }) {
      if (!isHourlyHalfHourSlot(digestSlot) || !UUID.test(claimToken || '') || !metrics
          || !Number.isSafeInteger(metrics.total_events_24h) || metrics.total_events_24h < 0
          || !Number.isSafeInteger(metrics.events_last_hour) || metrics.events_last_hour < 0
          || !Array.isArray(metrics.events) || metrics.events.length > 6
          || typeof summary !== 'string' || summary.length > 1000) throw new TypeError('invalid site error digest result');
      return sql.begin(async tx => {
        const rows = await tx`SELECT status, claim_token, lease_expires_at > CurrentUtcTimestamp() AS lease_valid
          FROM fam_site_error_digest_tasks WHERE digest_slot = ${digestSlot} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (current?.status !== 'claimed' || current.claim_token !== claimToken || current.lease_valid !== true) return false;
        await tx`UPDATE fam_site_error_digest_tasks SET status = Unwrap(CAST('completed' AS Utf8)), generated_at = CurrentUtcTimestamp(),
            metrics_json = ${JSON.stringify(metrics)}, summary = ${summary}, claimed_by = CAST(NULL AS Utf8?),
            claim_token = CAST(NULL AS Utf8?), lease_expires_at = CAST(NULL AS Timestamp?), updated_at = CurrentUtcTimestamp()
          WHERE digest_slot = ${digestSlot};`;
        return true;
      });
    },

    async retrySiteErrorDigestTask({ digestSlot, claimToken, errorCode = 'digest_failed' }) {
      if (!isHourlyHalfHourSlot(digestSlot) || !UUID.test(claimToken || '')
          || !['digest_failed', 'invalid_metrics'].includes(errorCode)) throw new TypeError('invalid site error digest retry');
      return sql.begin(async tx => {
        const rows = await tx`SELECT status, claim_token, lease_expires_at > CurrentUtcTimestamp() AS lease_valid
          FROM fam_site_error_digest_tasks WHERE digest_slot = ${digestSlot} LIMIT 1;`;
        const current = rows?.[0]?.[0];
        if (current?.status !== 'claimed' || current.claim_token !== claimToken || current.lease_valid !== true) return false;
        await tx`UPDATE fam_site_error_digest_tasks SET status = Unwrap(CAST('failed' AS Utf8)),
            available_at = CurrentUtcTimestamp() + Interval('PT5M'), last_error_code = ${errorCode},
            claimed_by = CAST(NULL AS Utf8?), claim_token = CAST(NULL AS Utf8?),
            lease_expires_at = CAST(NULL AS Timestamp?), updated_at = CurrentUtcTimestamp()
          WHERE digest_slot = ${digestSlot};`;
        return true;
      });
    },

    async recordSiteError({ eventCode, pageArea, occurredAt = new Date() }) {
      const bucket = new Date(occurredAt);
      if (!Number.isFinite(bucket.getTime())) throw new TypeError('invalid site error timestamp');
      bucket.setUTCMinutes(0, 0, 0);
      const hourBucket = bucket.toISOString();
      return sql.begin(async tx => {
        const priorRows = await tx`SELECT event_count FROM fam_site_error_counts
          WHERE hour_bucket = Unwrap(CAST(${hourBucket} AS Timestamp)) AND event_code = ${eventCode} AND page_area = ${pageArea} LIMIT 1;`;
        const count = Math.min(1000, Number(priorRows?.[0]?.[0]?.event_count ?? 0) + 1);
        await tx`UPSERT INTO fam_site_error_counts (hour_bucket, event_code, page_area, event_count, created_at, updated_at)
          VALUES (Unwrap(CAST(${hourBucket} AS Timestamp)), ${eventCode}, ${pageArea}, Unwrap(CAST(${count} AS Uint32)),
            CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
        return count;
      });
    },

    async listSiteErrorAlerts() {
      const result = await sql`SELECT hour_bucket, event_code, page_area, event_count
        FROM fam_site_error_counts
        WHERE hour_bucket >= CurrentUtcTimestamp() - Interval('PT24H')
          AND ((event_code = 'database_request_failed' AND event_count >= 3)
            OR (event_code = 'auth_backend_failed' AND event_count >= 5)
            OR (event_code IN ('js_runtime', 'unhandled_rejection') AND event_count >= 10)
            OR (event_code IN ('listings_load_failed', 'notifications_load_failed') AND event_count >= 8))
        ORDER BY hour_bucket DESC, event_count DESC LIMIT 20;`;
      return (result?.[0] ?? []).map(row => ({ ...row,
        severity: ['database_request_failed', 'auth_backend_failed'].includes(row.event_code) ? 'critical' : 'warning',
      }));
    },

    async getSchoolAgentDashboard(schoolId) {
      if (!schoolId) throw new TypeError('invalid school agent dashboard school');
      const [reports, ideas] = await Promise.all([
        sql`SELECT report_date, generated_at, summary, metrics_json FROM fam_agent_school_daily_reports WHERE school_id = ${schoolId} ORDER BY report_date DESC LIMIT 1;`,
        sql`SELECT id, report_date, title, summary, benefit, complexity, risk, evidence_kind, evidence_summary, proposed_by, status
          FROM fam_agent_ideas WHERE school_id = ${schoolId} AND status = 'pending' ORDER BY created_at ASC LIMIT 20;`,
      ]);
      const report = reports?.[0]?.[0] ?? null;
      let metrics = null;
      try { metrics = report?.metrics_json ? JSON.parse(report.metrics_json) : null; } catch { metrics = null; }
      return { report: report ? { report_date: report.report_date, generated_at: report.generated_at, summary: report.summary, metrics } : null,
        ideas: ideas?.[0] ?? [] };
    },

    async reviewSchoolAgentIdea({ id, schoolId, reviewerId, decision }) {
      if (!id || !schoolId || !reviewerId || !['approved', 'rejected'].includes(decision)) throw new TypeError('invalid school agent idea decision');
      return sql.begin(async tx => {
        const actorRows = await tx`SELECT school_id, role, active FROM fam_user_profiles WHERE user_id = ${reviewerId} LIMIT 1;`;
        const actor = actorRows?.[0]?.[0];
        if (!actor || actor.active !== true || actor.role !== 'school_admin' || actor.school_id !== schoolId) return false;
        const rows = await tx`SELECT status FROM fam_agent_ideas WHERE id = ${id} AND school_id = ${schoolId} LIMIT 1;`;
        if (rows?.[0]?.[0]?.status !== 'pending') return false;
        await tx`UPDATE fam_agent_ideas SET status = ${decision}, reviewed_by = ${reviewerId}, reviewed_at = CurrentUtcTimestamp()
          WHERE id = ${id} AND school_id = ${schoolId} AND status = 'pending';`;
        return true;
      });
    },

    async listNotificationReadStates(userId) {
      if (!userId) throw new TypeError('invalid notification state owner');
      const result = await sql`SELECT notification_key, read_at FROM fam_notification_reads
        WHERE user_id = ${userId} ORDER BY notification_key LIMIT 10001;`;
      return result?.[0] ?? [];
    },

    async saveNotificationReadStates(userId, notificationKeys) {
      if (!userId || !Array.isArray(notificationKeys) || notificationKeys.length > 100
          || notificationKeys.some(key => typeof key !== 'string' || key.length < 1 || key.length > 220 || /[\u0000-\u001f\u007f]/u.test(key))) {
        throw new TypeError('invalid notification read states');
      }
      const keys = [...new Set(notificationKeys)];
      return sql.begin(async tx => {
        for (const key of keys) {
          await tx`UPSERT INTO fam_notification_reads (user_id, notification_key, read_at)
            VALUES (${userId}, ${key}, CurrentUtcTimestamp());`;
        }
        return true;
      });
    },
  };
}
