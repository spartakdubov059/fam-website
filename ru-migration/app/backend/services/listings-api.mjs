import { profileIdentityRevision } from './profile-identity-revision.mjs';
import { submitListing } from './submit-listing.mjs';
import { submitIdea } from './submit-idea.mjs';
import { submitMessage } from './submit-message.mjs';
import { isSchoolClassName } from '../policies/school-catalog.mjs';
import { requestSchoolProfile } from './request-school-profile.mjs';
import { createSchoolPulseApi } from './school-pulse-api.mjs';
import { createAccountDeletionApi } from './account-deletion-api.mjs';
import { createSiteErrorTelemetry } from './site-error-telemetry.mjs';
import { hasFreshConfirmation } from '../auth/fresh-confirmation.mjs';
import { createRoleEmailVerification } from './role-email-verification.mjs';
import { createStepUpEmailVerification } from './step-up-email-verification.mjs';
import { parseMessageCursor, formatMessageCursor } from './message-page-cursor.mjs';
import { parseEventReviewCursor } from './event-review-cursor.mjs';
import { requestModerationAdvice } from './optional-local-moderation.mjs';

const MAX_CONTENT_SUBMISSION_BYTES = 16 * 1024;

const TARGET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function targetPageCursor(url) {
  const params = new URL(url || '/', 'http://localhost').searchParams;
  const after = params.get('after');
  if ([...params.keys()].some(key => key !== 'after') || params.getAll('after').length > 1
      || (after !== null && !TARGET_ID.test(after))) return { valid: false };
  return { valid: true, after };
}
async function targetPage(url, list, schoolId, actorId) {
  const cursor = targetPageCursor(url);
  if (!cursor.valid) return { status: 400, body: { ok: false, error: 'invalid_target_cursor' } };
  try {
    const rows = await list(schoolId, actorId, ...(cursor.after === null ? [] : [cursor.after]));
    if (!Array.isArray(rows) || rows.length > 101) throw new Error('incomplete_targets');
    const hasMore = rows.length > 100;
    const next = hasMore ? rows[99].id : null;
    if (hasMore && !TARGET_ID.test(next || '')) throw new Error('invalid_target');
    return { status: 200, body: { ok: true, targets: rows.slice(0, 100), has_more: hasMore, next_after: next } };
  } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
}

export function createListingsApi({ authenticate, resolveActor, repository, review, safetyKey, schools = null,
  pendingImages = null, now = Date.now, verificationKey, sendRoleVerificationEmail, emailVerification = null,
  stepUpCookie = null, sendStepUpEmail, stepUpEmailVerification = null, moderationAdvisor = null,
  moderationAdviceTimeoutMs = 10000 }) {
  const schoolPulseApi = createSchoolPulseApi({ authenticate, resolveActor, repository, now });
  const accountDeletionApi = createAccountDeletionApi({ authenticate, resolveActor, repository, pendingImages, now });
  const siteErrorTelemetry = createSiteErrorTelemetry({ repository, now: () => new Date(now()) });
  const roleEmailVerification = emailVerification || createRoleEmailVerification({ repository, verificationKey,
    sendEmail: sendRoleVerificationEmail, now });
  const stepUpVerification = stepUpEmailVerification || createStepUpEmailVerification({ repository, verificationKey,
    sendEmail: sendStepUpEmail, now });
  const discardUnlinkedPendingImage = async (userId, imageKey) => {
    if (typeof pendingImages?.delete !== 'function' || typeof repository?.claimPendingImageDeletion !== 'function'
        || typeof repository?.finishPendingImageCleanup !== 'function') return false;
    let claimToken = null;
    try {
      claimToken = await repository.claimPendingImageDeletion(userId, imageKey);
      if (!claimToken) return false;
      await pendingImages.delete(imageKey);
      return await repository.finishPendingImageCleanup(imageKey, claimToken, true);
    } catch {
      if (claimToken) {
        try { await repository.finishPendingImageCleanup(imageKey, claimToken, false); } catch { /* lease expiry permits retry */ }
      }
      return false;
    }
  };
  const schoolRoleSuspensionGate = async (actor) => {
    if (typeof repository?.getActiveAccountSuspension !== 'function') {
      return { status: 503, body: { ok: false, error: 'suspension_status_unavailable' } };
    }
    try {
      const suspension = await repository.getActiveAccountSuspension(actor.school_id, actor.id);
      return suspension ? { status: 403, body: { ok: false, error: 'account_suspended' } } : null;
    } catch {
      return { status: 503, body: { ok: false, error: 'database_unavailable' } };
    }
  };
  return async function handle(req, functionContext = null) {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname === '/api/v1/moderation/advice' && req.method === 'POST') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id || !['school_admin', 'council_member'].includes(actor.role)) {
        return { status: 403, body: { ok: false, error: 'forbidden' } };
      }
      const gate = await schoolRoleSuspensionGate(actor); if (gate) return gate;
      let input;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!input || Object.keys(input).length !== 2 || !['listing', 'message'].includes(input.kind)
          || typeof input.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id)) {
        return { status: 400, body: { ok: false, error: 'invalid_advice_request' } };
      }
      if (input.kind === 'message' && actor.role !== 'school_admin') return { status: 403, body: { ok: false, error: 'forbidden' } };
      if (typeof moderationAdvisor?.advise !== 'function' || typeof repository?.getPendingModerationText !== 'function') {
        return { status: 503, body: { ok: false, error: 'advice_unavailable' } };
      }
      try {
        const text = await repository.getPendingModerationText({ ...input, schoolId: actor.school_id });
        if (typeof text !== 'string') return { status: 404, body: { ok: false, error: 'pending_item_unavailable' } };
        const advice = await requestModerationAdvice(moderationAdvisor, text, moderationAdviceTimeoutMs);
        return { status: 200, body: { ok: true, advice, advisory_only: true } };
      } catch { return { status: 503, body: { ok: false, error: 'advice_unavailable' } }; }
    }
    if (pathname === '/api/v1/me/step-up/email' && req.method === 'POST') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      if (!identity.issuer || !identity.subject) return { status: 403, body: { ok: false, error: 'verified_identity_required' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input?.action === 'send') {
        let result;
        try { result = await stepUpVerification.start(identity, functionContext?.token?.access_token); }
        catch { return { status: 503, body: { ok: false, error: 'step_up_verification_unavailable' } }; }
        return result.ok ? { status: 200, body: { ok: true, sent: true } }
          : { status: ['step_up_unavailable', 'email_delivery_unavailable', 'verified_email_required'].includes(result.code) ? 503 : 429,
            body: { ok: false, error: result.code || 'step_up_verification_unavailable',
              ...(Number.isSafeInteger(result.retry_after_seconds) && result.retry_after_seconds > 0 && result.retry_after_seconds <= 3600
                ? { retry_after_seconds: result.retry_after_seconds } : {}) } };
      }
      if (input?.action === 'verify') {
        if (!stepUpCookie?.issue) return { status: 503, body: { ok: false, error: 'step_up_unavailable' } };
        let result;
        try { result = await stepUpVerification.verify(identity, input.code); }
        catch { return { status: 503, body: { ok: false, error: 'step_up_verification_unavailable' } }; }
        if (!result.ok) return { status: result.code === 'step_up_unavailable' ? 503 : 400,
          body: { ok: false, error: result.code || 'invalid_verification_code' } };
        const issued = stepUpCookie.issue(identity);
        return { status: 200, body: { ok: true, expires_in: 600 }, headers: { 'set-cookie': issued.setCookie } };
      }
      return { status: 400, body: { ok: false, error: 'invalid_step_up_action' } };
    }
    if (pathname === '/api/v1/notification-reads' && (req.method === 'GET' || req.method === 'POST')) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (req.method === 'GET') {
        if (typeof repository?.listNotificationReadStates !== 'function') return { status: 503, body: { ok: false, error: 'notification_state_unavailable' } };
        try {
          const notificationKeys = await repository.listNotificationReadStates(actor.id);
          if (!Array.isArray(notificationKeys) || notificationKeys.length > 10_000) {
            return { status: 503, body: { ok: false, error: 'notification_state_incomplete' } };
          }
          return { status: 200, body: { ok: true, notification_keys: notificationKeys.map(row => row.notification_key) } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 16 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input && Object.hasOwn(input, 'lookup_keys')) {
        const keys = input.lookup_keys;
        if (Object.hasOwn(input, 'notification_keys') || !Array.isArray(keys) || keys.length > 100
            || keys.some(key => typeof key !== 'string' || key.length < 1 || key.length > 220 || /[\u0000-\u001f\u007f]/u.test(key)))
          return { status: 400, body: { ok: false, error: 'invalid_notification_keys' } };
        if (typeof repository?.lookupNotificationReadStates !== 'function')
          return { status: 503, body: { ok: false, error: 'notification_state_unavailable' } };
        try {
          const rows = await repository.lookupNotificationReadStates(actor.id, [...new Set(keys)]);
          if (!Array.isArray(rows) || rows.length > keys.length)
            return { status: 503, body: { ok: false, error: 'notification_state_incomplete' } };
          return { status: 200, body: { ok: true, notification_keys: rows.map(row => row.notification_key) } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (typeof input?.expected_account_id !== 'string' || !TARGET_ID.test(input.expected_account_id))
        return { status: 400, body: { ok: false, error: 'account_confirmation_required' } };
      if (input.expected_account_id.toLowerCase() !== actor.id.toLowerCase())
        return { status: 409, body: { ok: false, error: 'account_changed' } };
      const keys = input?.notification_keys;
      if (!Array.isArray(keys) || keys.length > 100 || keys.some(key => typeof key !== 'string'
          || key.length < 1 || key.length > 220 || /[\u0000-\u001f\u007f]/u.test(key))) {
        return { status: 400, body: { ok: false, error: 'invalid_notification_keys' } };
      }
      if (typeof repository?.saveNotificationReadStates !== 'function') return { status: 503, body: { ok: false, error: 'notification_state_unavailable' } };
      try {
        await repository.saveNotificationReadStates(actor.id, [...new Set(keys)]);
        return { status: 200, body: { ok: true } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/notifications/messages') {
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_notification_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.listRecentIncomingNotificationMessages !== 'function')
        return { status: 503, body: { ok: false, error: 'notification_feed_unavailable' } };
      try {
        const rows = await repository.listRecentIncomingNotificationMessages(actor.id, actor.school_id, ...(before === null ? [] : [before]));
        if (!Array.isArray(rows) || rows.length > 51)
          return { status: 503, body: { ok: false, error: 'notification_feed_incomplete' } };
        const hasMore = rows.length > 50;
        const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].id) : null;
        const messages = rows.slice(0, 50).filter(row => row?.receiver_id === actor.id).map(row => ({
          id: row.id, sender_id: row.sender_id, receiver_id: row.receiver_id, listing_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.listing_id || '') ? row.listing_id : null,
          body: typeof row.body === 'string' ? row.body.slice(0, 100) : '',
          is_read: row.is_read === true, created_at: row.created_at,
        }));
        let unreadBadgeCount = null;
        if (before === null && typeof repository.countUnreadIncomingMessages === 'function') {
          try {
            const count = await repository.countUnreadIncomingMessages(actor.id, actor.school_id);
            if (Number.isInteger(count) && count >= 0 && count <= 10) unreadBadgeCount = count;
          } catch { /* The feed remains available when the badge cannot be verified. */ }
        }
        return { status: 200, body: { ok: true, messages, has_more: hasMore, next_cursor: nextCursor,
          unread_badge_count: unreadBadgeCount } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    const activeListingMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if (req.method === 'GET' && activeListingMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.getActiveSchoolListing !== 'function')
        return { status: 503, body: { ok: false, error: 'listing_read_unavailable' } };
      try {
        const listing = await repository.getActiveSchoolListing(actor.school_id, activeListingMatch[1]);
        return listing ? { status: 200, body: { ok: true, listing } }
          : { status: 404, body: { ok: false, error: 'listing_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/notifications/listings') {
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_notification_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.listRecentSchoolNotificationListings !== 'function')
        return { status: 503, body: { ok: false, error: 'notification_feed_unavailable' } };
      try {
        const rows = await repository.listRecentSchoolNotificationListings(actor.school_id, actor.id, ...(before === null ? [] : [before]));
        if (!Array.isArray(rows) || rows.length > 9) return { status: 503, body: { ok: false, error: 'notification_feed_incomplete' } };
        const hasMore = rows.length > 8;
        const nextCursor = hasMore ? formatMessageCursor(rows[7].cursor_micros, rows[7].id) : null;
        const listings = rows.slice(0, 8).map(row => ({
          id: typeof row?.id === 'string' ? row.id : '',
          title: typeof row?.title === 'string' ? row.title.slice(0, 80) : '',
          is_event: row?.is_event === true,
          created_at: row?.created_at ?? null,
        })).filter(row => row.id);
        return { status: 200, body: { ok: true, listings, has_more: hasMore, next_cursor: nextCursor } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (pathname === '/api/v1/site-errors') return siteErrorTelemetry(req);
    if (pathname === '/api/v1/me/account') return accountDeletionApi(req);
    if (req.method === 'DELETE' && /^\/api\/v1\/school\/accounts\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pathname)) return accountDeletionApi(req);
    if (req.method === 'PATCH' && /^\/api\/v1\/deletion-requests\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pathname)) return accountDeletionApi(req);
    if (pathname === '/api/v1/pulse' || pathname.startsWith('/api/v1/pulse/')) return schoolPulseApi(req);
    const readMessageMatch = pathname.match(/^\/api\/v1\/messages\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/read$/i);
    const avatarReviewMatch = pathname.match(/^\/api\/v1\/avatars\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/moderation$/i);
    const pendingMessageReviewMatch = pathname.match(/^\/api\/v1\/messages\/moderation\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const staffVerificationMatch = pathname.match(/^\/api\/v1\/staff-verifications\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const schoolIdeaImageReviewMatch = pathname.match(/^\/api\/v1\/school\/ideas\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/images$/i);
    const schoolIdeaTextReviewMatch = pathname.match(/^\/api\/v1\/school\/ideas\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/moderation$/i);
    const schoolIdeaWorkflowMatch = pathname.match(/^\/api\/v1\/school\/ideas\/workflow\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/status$/i);
    const listingContactMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/contact$/i);
    const schoolListingDeleteMatch = pathname.match(/^\/api\/v1\/school\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const ownListingMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const schoolIdeaDeleteMatch = pathname.match(/^\/api\/v1\/ideas\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const moderationMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/moderation$/i);
    const eventOccupancyMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/occupancy$/i);
    const eventRegistrationMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/registrations$/i);
    const eventReviewMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/registrations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const eventCancellationMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/registrations\/me$/i);
    const profileRequestMatch = pathname.match(/^\/api\/v1\/profile-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    const roleRequestMatch = pathname.match(/^\/api\/v1\/role-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if ((req.method === 'GET' || req.method === 'PATCH') && pathname === '/api/v1/school/admin/safety-reports') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (req.method === 'GET') {
        if (typeof repository?.listSchoolSafetyReports !== 'function') return { status: 503, body: { ok: false, error: 'safety_reports_unavailable' } };
        try { return { status: 200, body: { ok: true, ...(await repository.listSchoolSafetyReports(actor.school_id)) } }; }
        catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const validFingerprint = typeof input?.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(input.fingerprint);
      const validCategory = ['targeted_harassment', 'hate_or_discrimination', 'threat_or_intimidation', 'negative_personal_call',
        'spam_or_repeated_abuse', 'unsafe_image', 'personal_data_in_image', 'unclear_safety_signal'].includes(input?.category);
      const validSource = ['message', 'idea', 'listing', 'image'].includes(input?.source_kind);
      if (!validFingerprint || !validCategory || !validSource) return { status: 400, body: { ok: false, error: 'invalid_safety_report' } };
      if (typeof repository?.acknowledgeSchoolSafetyReport !== 'function') return { status: 503, body: { ok: false, error: 'safety_reports_unavailable' } };
      try {
        const updated = await repository.acknowledgeSchoolSafetyReport({ schoolId: actor.school_id, reviewerId: actor.id,
          fingerprint: input.fingerprint, category: input.category, sourceKind: input.source_kind });
        return updated ? { status: 200, body: { ok: true } } : { status: 404, body: { ok: false, error: 'safety_report_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/school/admin/overview') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.getSchoolAdminOverview !== 'function') return { status: 503, body: { ok: false, error: 'overview_unavailable' } };
      try { return { status: 200, body: { ok: true, ...(await repository.getSchoolAdminOverview(actor.school_id)) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/school/admin/agent-dashboard') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.getSchoolAgentDashboard !== 'function') return { status: 503, body: { ok: false, error: 'agent_dashboard_unavailable' } };
      try { return { status: 200, body: { ok: true, ...(await repository.getSchoolAgentDashboard(actor.school_id)) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    const agentIdeaReview = pathname.match(/^\/api\/v1\/school\/admin\/agent-ideas\/([a-f0-9]{64})$/);
    if (req.method === 'PATCH' && agentIdeaReview) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const decision = input?.decision === 'approve' ? 'approved' : input?.decision === 'reject' ? 'rejected' : null;
      if (!decision) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (typeof repository?.reviewSchoolAgentIdea !== 'function') return { status: 503, body: { ok: false, error: 'agent_dashboard_unavailable' } };
      try { const changed = await repository.reviewSchoolAgentIdea({ id: agentIdeaReview[1], schoolId: actor.school_id, reviewerId: actor.id, decision });
        return changed ? { status: 200, body: { ok: true, status: decision } } : { status: 409, body: { ok: false, error: 'idea_unavailable' } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/me/avatar') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      let input;
      try { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const key = input?.image_key;
      if (typeof key !== 'string' || !new RegExp(`^pending/${actor.id}/[0-9a-f-]{36}\\.webp$`, 'i').test(key)) return { status: 400, body: { ok: false, error: 'invalid_image' } };
      // A review may finish before a client retries a lost response. The
      // owner-scoped receipt remains valid even after rejected media expires.
      if (typeof repository?.findAvatarReviewSubmission === 'function') {
        try {
          const previous = await repository.findAvatarReviewSubmission({ userId: actor.id, schoolId: actor.school_id, imageKey: key });
          if (previous) return { status: 200, body: { ok: true, status: previous.status, request_id: previous.id } };
        } catch { return { status: 503, body: { ok: false, error: 'avatar_review_unavailable' } }; }
      }
      if (!pendingImages || typeof pendingImages.get !== 'function') return { status: 503, body: { ok: false, error: 'media_unavailable' } };
      let pendingImage;
      try { pendingImage = await pendingImages.get(key); } catch { return { status: 503, body: { ok: false, error: 'media_unavailable' } }; }
      if (!Buffer.isBuffer(pendingImage) && !(pendingImage instanceof Uint8Array)) return { status: 400, body: { ok: false, error: 'invalid_image' } };
      if (pendingImage.byteLength === 0) return { status: 400, body: { ok: false, error: 'invalid_image' } };
      if (pendingImage.byteLength > 2 * 1024 * 1024) return { status: 413, body: { ok: false, error: 'image_too_large' } };
      if (typeof repository?.createAvatarReview !== 'function') return { status: 503, body: { ok: false, error: 'avatar_review_unavailable' } };
      try {
        const reviewRequest = await repository.createAvatarReview({ userId: actor.id, schoolId: actor.school_id, imageKey: key });
        if (reviewRequest?.code === 'rate_limited') {
          await discardUnlinkedPendingImage(actor.id, key);
          return { status: 429, body: { ok: false, error: 'rate_limited' } };
        }
        return reviewRequest ? { status: 202, body: { ok: true, status: 'pending', request_id: reviewRequest.id } }
          : { status: 409, body: { ok: false, error: 'avatar_review_already_pending_or_image_unavailable' } };
      } catch {
        await discardUnlinkedPendingImage(actor.id, key);
        return { status: 503, body: { ok: false, error: 'database_unavailable' } };
      }
    }
    if (req.method === 'GET' && pathname === '/api/v1/avatars/moderation') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams, before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before' || params.getAll(key).length !== 1)
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_avatar_review_cursor' } };
      if (typeof repository?.listPendingAvatarReviewsPage === 'function') {
        try { return { status: 200, body: { ok: true, ...await repository.listPendingAvatarReviewsPage(actor.school_id, before) } }; }
        catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (before !== null || typeof repository?.listPendingAvatarReviews !== 'function') return { status: 503, body: { ok: false, error: 'avatar_review_unavailable' } };
      try { return { status: 200, body: { ok: true, requests: await repository.listPendingAvatarReviews(actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && avatarReviewMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const decision = input?.decision === 'approve' ? 'approved' : input?.decision === 'reject' ? 'rejected' : null;
      if (!decision) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (typeof repository?.moderateAvatarReview !== 'function') return { status: 503, body: { ok: false, error: 'avatar_review_unavailable' } };
      try {
        const changed = await repository.moderateAvatarReview(avatarReviewMatch[1], actor.school_id, actor.id, decision);
        return changed ? { status: 200, body: { ok: true, status: decision } } : { status: 409, body: { ok: false, error: 'avatar_review_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/schools') {
      try {
        const catalogue = typeof repository?.listSchools === 'function' ? await repository.listSchools() : schools;
        if (!Array.isArray(catalogue) || catalogue.length > 10000
            || catalogue.some(item => !item || typeof item.id !== 'string' || typeof item.name !== 'string')) {
          return { status: 503, body: { ok: false, error: 'school_catalog_unavailable' } };
        }
        return { status: 200, body: { ok: true, schools: catalogue.map(({ id, name }) => ({ id, name })) } };
      } catch { return { status: 503, body: { ok: false, error: 'school_catalog_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/profile-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      if (typeof repository?.getSchoolProfileRequest !== 'function') return { status: 503, body: { ok: false, error: 'profile_request_status_unavailable' } };
      try {
        const request = await repository.getSchoolProfileRequest(identity.issuer, identity.subject);
        return { status: 200, body: { ok: true, request,
          email_verified: await roleEmailVerification.isVerified(identity),
          email_verification_available: roleEmailVerification.available === true } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/profile-requests/email-verification') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.id) return { status: 409, body: { ok: false, error: 'profile_exists' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      try {
        if (input?.action === 'send') {
          const result = await roleEmailVerification.startForIdentity(identity, functionContext?.token?.access_token);
          if (result?.ok) return { status: result.already_verified ? 200 : 202,
            body: { ok: true, sent: result.sent === true, already_verified: result.already_verified === true } };
          const status = ['email_send_cooldown', 'email_send_rate_limited'].includes(result?.code) ? 429
            : result?.code === 'verified_email_required' ? 403 : 503;
          return { status, body: { ok: false, error: result?.code || 'email_verification_unavailable',
            ...(Number.isSafeInteger(result?.retry_after_seconds) ? { retry_after_seconds: result.retry_after_seconds } : {}) } };
        }
        if (input?.action === 'verify') {
          const result = await roleEmailVerification.verifyForIdentity(identity, input.code);
          if (result?.ok && result.verified) return { status: 200, body: { ok: true, email_verified: true } };
          const status = ['verification_code_expired', 'verification_code_locked'].includes(result?.code) ? 410
            : result?.code === 'invalid_verification_code' ? 400 : result?.code === 'verified_email_required' ? 403 : 503;
          return { status, body: { ok: false, error: result?.code || 'email_verification_unavailable' } };
        }
        return { status: 400, body: { ok: false, error: 'invalid_email_verification_action' } };
      } catch { return { status: 503, body: { ok: false, error: 'email_verification_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/role-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      if (typeof repository?.getSchoolRoleRequest !== 'function') return { status: 503, body: { ok: false, error: 'role_request_unavailable' } };
      try {
        let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
        return { status: 200, body: { ok: true, role: actor?.role ?? null,
          email_verified: await roleEmailVerification.isVerified(identity),
          email_verification_available: roleEmailVerification.available === true,
          request: await repository.getSchoolRoleRequest(identity.issuer, identity.subject) } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/role-requests/email-verification') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || actor.role !== 'student' || !actor.school_id) return { status: 403, body: { ok: false, error: 'student_profile_required' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (input?.action === 'send') {
        try {
          const result = await roleEmailVerification.start(identity, actor, functionContext?.token?.access_token);
          if (result?.ok) return { status: result.already_verified ? 200 : 202, body: { ok: true, sent: result.sent === true, already_verified: result.already_verified === true } };
          const status = ['email_send_cooldown', 'email_send_rate_limited'].includes(result?.code) ? 429
            : ['student_profile_required', 'verified_email_required'].includes(result?.code) ? 403 : 503;
          return { status, body: { ok: false, error: result?.code || 'email_verification_unavailable',
            ...(Number.isSafeInteger(result?.retry_after_seconds) ? { retry_after_seconds: result.retry_after_seconds } : {}) } };
        } catch { return { status: 503, body: { ok: false, error: 'email_verification_unavailable' } }; }
      }
      if (input?.action === 'verify') {
        try {
          const result = await roleEmailVerification.verify(identity, actor, input.code);
          if (result?.ok && result.verified) return { status: 200, body: { ok: true, email_verified: true } };
          const status = ['verification_code_expired', 'verification_code_locked'].includes(result?.code) ? 410
            : result?.code === 'invalid_verification_code' ? 400
              : result?.code === 'student_profile_required' || result?.code === 'verified_email_required' ? 403 : 503;
          return { status, body: { ok: false, error: result?.code || 'email_verification_unavailable' } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      return { status: 400, body: { ok: false, error: 'invalid_email_verification_action' } };
    }
    if (req.method === 'POST' && pathname === '/api/v1/role-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || actor.role !== 'student' || !actor.school_id) return { status: 403, body: { ok: false, error: 'student_profile_required' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const requested_role = input?.requested_role === 'Участник Ученического совета' ? 'council_member'
        : input?.requested_role === 'Администратор' ? 'school_admin' : null;
      if (!requested_role) return { status: 400, body: { ok: false, error: 'invalid_requested_role' } };
      try {
        if (!await roleEmailVerification.isVerified(identity)) return { status: 403, body: { ok: false, error: 'email_verification_required' } };
      } catch { return { status: 503, body: { ok: false, error: 'email_verification_unavailable' } }; }
      if (typeof repository?.createSchoolRoleRequest !== 'function') return { status: 503, body: { ok: false, error: 'role_request_unavailable' } };
      try {
        const result = await repository.createSchoolRoleRequest({ issuer: identity.issuer, subject: identity.subject, requested_role });
        return result?.ok ? { status: result.already_exists ? 200 : 202, body: result }
          : { status: result?.code === 'student_profile_required' ? 403 : 503, body: { ok: false, error: result?.code || 'database_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/role-requests/review') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const after = params.get('after');
      if ([...params.keys()].some(key => key !== 'after') || params.getAll('after').length > 1
          || (after !== null && !parseMessageCursor(after))) return { status: 400, body: { ok: false, error: 'invalid_review_cursor' } };
      if (typeof repository?.listPendingSchoolRoleRequests !== 'function') return { status: 503, body: { ok: false, error: 'role_review_unavailable' } };
      try {
        const rows = await repository.listPendingSchoolRoleRequests(actor.school_id, ...(after === null ? [] : [after]));
        if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_review_queue');
        const hasMore = rows.length > 50;
        const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].request_id) : null;
        const requests = rows.slice(0, 50).map(request => ({
          request_id: request.request_id,
          account_code: typeof request.user_id === 'string' ? request.user_id.slice(-6).toUpperCase() : '',
          applicant_name: [request.first_name, request.last_name].filter(value => typeof value === 'string' && value.trim())
            .map(value => value.trim().slice(0, 60)).join(' '),
          class_name: typeof request.class_name === 'string' ? request.class_name.slice(0, 8) : '',
          requested_role: request.requested_role,
          status: request.status,
          created_at: request.created_at ?? null,
          review_started_at: request.review_started_at ?? null,
          review_started_by_me: request.review_started_by === actor.id,
        }));
        return { status: 200, body: { ok: true, requests, has_more: hasMore, next_cursor: nextCursor } };
      }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/role-management/targets') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listSchoolRoleTargets !== 'function') return { status: 503, body: { ok: false, error: 'role_management_unavailable' } };
      return targetPage(req.url, repository.listSchoolRoleTargets.bind(repository), actor.school_id, actor.id);
    }
    const roleManagementTarget = pathname.match(/^\/api\/v1\/role-management\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if (req.method === 'PATCH' && roleManagementTarget) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      if (!hasFreshConfirmation(identity, now())) return { status: 403, body: { ok: false, error: 'fresh_authentication_required' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.revokeSchoolRole !== 'function') return { status: 503, body: { ok: false, error: 'role_management_unavailable' } };
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input?.action !== 'revoke') return { status: 400, body: { ok: false, error: 'invalid_action' } };
      try {
        const result = await repository.revokeSchoolRole({ schoolId: actor.school_id, actorId: actor.id, targetId: roleManagementTarget[1] });
        if (result?.ok) return { status: 200, body: result };
        const status = result?.code === 'target_unavailable' ? 404 : result?.code === 'forbidden' ? 403
          : result?.code === 'last_school_admin' || result?.code === 'role_unavailable' ? 409 : 400;
        return { status, body: { ok: false, error: result?.code || 'role_update_failed' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/suspensions') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listActiveAccountSuspensions !== 'function') return { status: 503, body: { ok: false, error: 'suspensions_unavailable' } };
      try { return { status: 200, body: { ok: true, suspensions: await repository.listActiveAccountSuspensions(actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/suspensions/targets') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listSuspensionTargets !== 'function') return { status: 503, body: { ok: false, error: 'suspensions_unavailable' } };
      return targetPage(req.url, repository.listSuspensionTargets.bind(repository), actor.school_id, actor.id);
    }
    const suspensionAction = pathname.match(/^\/api\/v1\/suspensions\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if (req.method === 'PATCH' && suspensionAction) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      if (!hasFreshConfirmation(identity, now())) {
        return { status: 403, body: { ok: false, error: 'fresh_authentication_required' } };
      }
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input?.action === 'issue') {
        const durationHours = Number(input.duration_hours);
        const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
        const digits = (reason.match(/[0-9]/g) || []).length;
        const hasContact = /https?:\/\/|www\.|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(reason) || digits >= 11;
        if (![24, 72, 168].includes(durationHours)) return { status: 400, body: { ok: false, error: 'invalid_duration' } };
        if (reason.length < 15 || reason.length > 400 || hasContact) return { status: 400, body: { ok: false, error: 'invalid_reason' } };
        if (suspensionAction[1] === actor.id) return { status: 400, body: { ok: false, error: 'cannot_suspend_self' } };
        if (typeof repository?.issueAccountSuspension !== 'function') return { status: 503, body: { ok: false, error: 'suspensions_unavailable' } };
        try {
          const result = await repository.issueAccountSuspension({ schoolId: actor.school_id, targetId: suspensionAction[1], actorId: actor.id, durationHours, reason });
          return result?.ok ? { status: 201, body: { ok: true, suspension: result.suspension } }
            : { status: result?.code === 'target_unavailable' ? 404 : result?.code === 'already_suspended' ? 409 : 403, body: { ok: false, error: result?.code || 'suspension_failed' } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (input?.action === 'lift') {
        if (suspensionAction[1] === actor.id) return { status: 400, body: { ok: false, error: 'cannot_manage_self' } };
        if (typeof repository?.liftAccountSuspension !== 'function') return { status: 503, body: { ok: false, error: 'suspensions_unavailable' } };
        try {
          const lifted = await repository.liftAccountSuspension({ schoolId: actor.school_id, targetId: suspensionAction[1], actorId: actor.id });
          return lifted ? { status: 200, body: { ok: true, status: 'lifted' } }
            : { status: 409, body: { ok: false, error: 'suspension_unavailable' } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      return { status: 400, body: { ok: false, error: 'invalid_action' } };
    }
    if (req.method === 'GET' && pathname === '/api/v1/me/suspension') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.getActiveAccountSuspension !== 'function') return { status: 503, body: { ok: false, error: 'suspension_status_unavailable' } };
      try {
        const suspension = await repository.getActiveAccountSuspension(actor.school_id, actor.id);
        return { status: 200, body: { ok: true, suspended: Boolean(suspension), suspension } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/deletion-requests/targets') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'council_member' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      if (typeof repository?.listAccountDeletionTargets !== 'function') return { status: 503, body: { ok: false, error: 'deletion_requests_unavailable' } };
      try { return { status: 200, body: { ok: true, targets: await repository.listAccountDeletionTargets(actor.school_id, actor.id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/deletion-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'council_member' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      if (typeof repository?.listOwnAccountDeletionRequests !== 'function') return { status: 503, body: { ok: false, error: 'deletion_requests_unavailable' } };
      try { return { status: 200, body: { ok: true, requests: await repository.listOwnAccountDeletionRequests(actor.school_id, actor.id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/deletion-requests/review') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listPendingAccountDeletionRequests !== 'function') return { status: 503, body: { ok: false, error: 'deletion_requests_unavailable' } };
      try { return { status: 200, body: { ok: true, requests: await repository.listPendingAccountDeletionRequests(actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    const deletionReview = pathname.match(/^\/api\/v1\/deletion-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if (req.method === 'PATCH' && deletionReview) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input?.decision !== 'reject') return { status: 400, body: { ok: false, error: 'unsupported_decision' } };
      const note = typeof input.review_note === 'string' ? input.review_note.trim().slice(0, 240) : '';
      if (typeof repository?.rejectAccountDeletionRequest !== 'function') return { status: 503, body: { ok: false, error: 'deletion_requests_unavailable' } };
      try {
        const rejected = await repository.rejectAccountDeletionRequest(deletionReview[1], actor.school_id, actor.id, note);
        return rejected ? { status: 200, body: { ok: true, status: 'rejected' } }
          : { status: 409, body: { ok: false, error: 'request_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/deletion-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'council_member' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const targetId = typeof input?.target_id === 'string' ? input.target_id : '';
      const reasonCode = input?.reason_code;
      const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId) || targetId === actor.id) {
        return { status: 400, body: { ok: false, error: 'invalid_target' } };
      }
      if (!['rules_violation', 'harassment', 'fake_account', 'spam', 'other'].includes(reasonCode)) return { status: 400, body: { ok: false, error: 'invalid_reason_code' } };
      if (reason.length < 15 || reason.length > 500) return { status: 400, body: { ok: false, error: 'invalid_reason' } };
      const digits = reason.replace(/\D/g, '');
      if (/(?:https?:\/\/|www\.|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i.test(reason) || digits.length >= 11) {
        return { status: 400, body: { ok: false, error: 'personal_contact_not_allowed' } };
      }
      if (typeof repository?.createAccountDeletionRequest !== 'function') return { status: 503, body: { ok: false, error: 'deletion_requests_unavailable' } };
      try {
        const result = await repository.createAccountDeletionRequest({ schoolId: actor.school_id, requesterId: actor.id, targetId, reasonCode, reason });
        return result?.ok ? { status: result.already_exists ? 200 : 202, body: result }
          : { status: result?.code === 'requester_unavailable' ? 403 : 404, body: { ok: false, error: result?.code || 'request_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && roleRequestMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      try {
        if (input?.action === 'start_review') {
          const started = await repository.startSchoolRoleRequestReview(roleRequestMatch[1], actor.school_id, actor.id);
          return started ? { status: 200, body: { ok: true, status: 'reviewing' } } : { status: 409, body: { ok: false, error: 'role_request_unavailable' } };
        }
        if (!['approve', 'reject'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
        const note = typeof input.review_note === 'string' ? input.review_note.trim().slice(0, 240) : '';
        const updated = await repository.reviewSchoolRoleRequest(roleRequestMatch[1], actor.school_id, actor.id, input.decision, note);
        return updated ? { status: 200, body: { ok: true, status: input.decision === 'approve' ? 'approved' : 'rejected' } }
          : { status: 409, body: { ok: false, error: 'role_request_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/profile-requests') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let emailVerified;
      try { emailVerified = await roleEmailVerification.isVerified(identity); }
      catch { return { status: 503, body: { ok: false, error: 'email_verification_unavailable' } }; }
      if (!emailVerified) return { status: roleEmailVerification.available ? 403 : 503,
        body: { ok: false, error: roleEmailVerification.available ? 'email_verification_required' : 'email_verification_unavailable' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const result = await requestSchoolProfile({ identity, input, repository });
      const status = result.ok ? 202 : result.code === 'profile_exists' ? 409
        : result.code === 'database_unavailable' ? 503 : 400;
      return { status, body: result };
    }
    if (req.method === 'GET' && pathname === '/api/v1/profile-requests/review') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listPendingSchoolProfileRequests !== 'function') return { status: 503, body: { ok: false, error: 'profile_review_unavailable' } };
      const params = new URL(req.url || '/', 'http://localhost').searchParams, after = params.get('after');
      if ([...params.keys()].some(key => key !== 'after') || params.getAll('after').length > 1 || (after !== null && !parseMessageCursor(after)))
        return { status: 400, body: { ok: false, error: 'invalid_review_cursor' } };
      try {
        const rows = await repository.listPendingSchoolProfileRequests(actor.school_id, ...(after === null ? [] : [after]));
        if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_review_queue');
        const hasMore = rows.length > 50;
        const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].request_id) : null;
        return { status: 200, body: { ok: true, requests: rows.slice(0, 50).map(({ cursor_micros, ...row }) => row), has_more: hasMore, next_cursor: nextCursor } };
      }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/staff-verifications') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.listPendingSchoolStaffVerifications !== 'function') return { status: 503, body: { ok: false, error: 'staff_review_unavailable' } };
      const params = new URL(req.url || '/', 'http://localhost').searchParams, after = params.get('after');
      if ([...params.keys()].some(key => key !== 'after') || params.getAll('after').length > 1
          || (after !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(after)))
        return { status: 400, body: { ok: false, error: 'invalid_review_cursor' } };
      try {
        const rows = await repository.listPendingSchoolStaffVerifications(actor.school_id, ...(after === null ? [] : [after]));
        if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_review_queue');
        const hasMore = rows.length > 50, nextCursor = hasMore ? rows[49].user_id : null;
        return { status: 200, body: { ok: true, requests: rows.slice(0, 50).filter(item => item.user_id !== actor.id), has_more: hasMore, next_cursor: nextCursor } };
      }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && staffVerificationMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['approved', 'rejected'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (staffVerificationMatch[1].toLowerCase() === actor.id.toLowerCase()) return { status: 403, body: { ok: false, error: 'independent_review_required' } };
      if (typeof repository?.reviewSchoolStaffVerification !== 'function') return { status: 503, body: { ok: false, error: 'staff_review_unavailable' } };
      try {
        const changed = await repository.reviewSchoolStaffVerification({ userId: staffVerificationMatch[1], schoolId: actor.school_id, reviewerId: actor.id, decision: input.decision });
        return changed ? { status: 200, body: { ok: true, status: input.decision } }
          : { status: 404, body: { ok: false, error: 'staff_verification_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && profileRequestMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['approve', 'reject'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      try {
        const changed = await repository.reviewSchoolProfileRequest(profileRequestMatch[1], actor.school_id, actor.id, input.decision);
        return changed ? { status: 200, body: { ok: true, status: input.decision === 'approve' ? 'approved' : 'rejected' } }
          : { status: 404, body: { ok: false, error: 'profile_request_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/listings/moderation') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams, before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before' || params.getAll(key).length !== 1)
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_listing_cursor' } };
      if (typeof repository?.listPendingListingsPage === 'function') {
        try { return { status: 200, body: { ok: true, ...await repository.listPendingListingsPage(actor.school_id, before),
          ...(moderationAdvisor ? { advice_available: true } : {}) } }; }
        catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (before !== null || typeof repository?.listPendingListings !== 'function') return { status: 503, body: { ok: false, error: 'moderation_unavailable' } };
      try { return { status: 200, body: { ok: true, listings: await repository.listPendingListings(actor.school_id),
        ...(moderationAdvisor ? { advice_available: true } : {}) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/school/ideas') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !parseMessageCursor(before))) return { status: 400, body: { ok: false, error: 'invalid_idea_cursor' } };
      if (typeof repository?.listPendingSchoolIdeas !== 'function') return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        const rows = await repository.listPendingSchoolIdeas(actor.school_id, actor.id, actor.role, ...(before === null ? [] : [before]));
        if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_ideas');
        const hasMore = rows.length > 50;
        const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].id) : null;
        return { status: 200, body: { ok: true, ideas: rows.slice(0, 50).map(({ cursor_micros, ...row }) => row),
          has_more: hasMore, next_cursor: nextCursor } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/school/ideas/workflow') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      const status = params.get('status');
      if ([...params.keys()].some(key => !['before', 'status'].includes(key)) || params.getAll('before').length > 1
          || params.getAll('status').length > 1 || (status !== null && !['new', 'in_progress', 'done', 'rejected'].includes(status))
          || (before !== null && !parseMessageCursor(before))) return { status: 400, body: { ok: false, error: 'invalid_idea_cursor' } };
      if (typeof repository?.listSchoolIdeaWorkflow !== 'function') return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        const rows = await repository.listSchoolIdeaWorkflow(actor.school_id, actor.id,
          ...(status !== null ? [before, status] : before === null ? [] : [before]));
        if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_ideas');
        const hasMore = rows.length > 50;
        const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].id) : null;
        return { status: 200, body: { ok: true, ideas: rows.slice(0, 50).map(({ cursor_micros, ...row }) => row),
          has_more: hasMore, next_cursor: nextCursor } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && schoolIdeaWorkflowMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['in_progress', 'done', 'rejected'].includes(input?.status)) return { status: 400, body: { ok: false, error: 'invalid_status' } };
      if (typeof repository?.updateSchoolIdeaWorkflow !== 'function') return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        const changed = await repository.updateSchoolIdeaWorkflow({ ideaId: schoolIdeaWorkflowMatch[1], schoolId: actor.school_id, reviewerId: actor.id, status: input.status });
        return changed ? { status: 200, body: { ok: true, admin_status: input.status } }
          : { status: 404, body: { ok: false, error: 'idea_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && schoolIdeaImageReviewMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['approve', 'reject'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (typeof repository?.reviewSchoolIdeaImages !== 'function') return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        const changed = await repository.reviewSchoolIdeaImages({ ideaId: schoolIdeaImageReviewMatch[1], schoolId: actor.school_id, reviewerId: actor.id, decision: input.decision });
        return changed ? { status: 200, body: { ok: true, image_status: input.decision === 'approve' ? 'approved' : 'rejected' } }
          : { status: 404, body: { ok: false, error: 'idea_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && schoolIdeaTextReviewMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || actor.role !== 'school_admin' || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['approve', 'reject'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (typeof repository?.reviewSchoolIdeaText !== 'function') return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        const changed = await repository.reviewSchoolIdeaText({ ideaId: schoolIdeaTextReviewMatch[1], schoolId: actor.school_id, reviewerId: actor.id, decision: input.decision });
        return changed ? { status: 200, body: { ok: true, ai_status: input.decision === 'approve' ? 'approved' : 'rejected' } }
          : { status: 404, body: { ok: false, error: 'idea_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && eventOccupancyMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 404, body: { ok: false, error: 'event_unavailable' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.school_id) return { status: 404, body: { ok: false, error: 'event_unavailable' } };
      if (typeof repository.getPublicEventOccupancy !== 'function') return { status: 503, body: { ok: false, error: 'event_read_unavailable' } };
      try {
        const taken = await repository.getPublicEventOccupancy(eventOccupancyMatch[1], actor.school_id);
        return taken === null ? { status: 404, body: { ok: false, error: 'event_unavailable' } }
          : { status: 200, body: { ok: true, taken } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/event-registrations') {
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(before)))
        return { status: 400, body: { ok: false, error: 'invalid_registration_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      try { return { status: 200, body: { ok: true, ...await repository.listEventRegistrations(actor.id, actor.school_id, before) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/event-registrations/review') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || !['school_admin', 'council_member'].includes(actor.role) || !actor.school_id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      const params = new URL(req.url || '/', 'http://localhost').searchParams, before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before' || params.getAll(key).length !== 1)
          || (before !== null && !parseEventReviewCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_event_review_cursor' } };
      if (typeof repository?.listPendingEventReviewsPage === 'function') {
        try { return { status: 200, body: { ok: true, ...await repository.listPendingEventReviewsPage(actor.school_id, before) } }; }
        catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (before !== null || typeof repository?.listPendingEventReviews !== 'function') return { status: 503, body: { ok: false, error: 'event_review_unavailable' } };
      try { return { status: 200, body: { ok: true, applications: await repository.listPendingEventReviews(actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && eventRegistrationMatch) {
      let bodyBytes = 0;
      for await (const chunk of req) {
        bodyBytes += chunk.length;
        if (bodyBytes > 16 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } };
      }
      if (bodyBytes > 0) return { status: 400, body: { ok: false, error: 'unexpected_body' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      try {
        const registration = await repository.registerForEvent(eventRegistrationMatch[1], actor.id, actor.school_id);
        return { status: 201, body: { ok: true, registration } };
      } catch (error) {
        if (error?.code === 'event_unavailable' || error?.code === 'school_mismatch') return { status: 404, body: { ok: false, error: 'event_unavailable' } };
        if (error?.code === 'organizer_registration') return { status: 403, body: { ok: false, error: 'organizer_cannot_register' } };
        if (error?.code === 'already_registered') return { status: 409, body: { ok: false, error: 'already_registered' } };
        if (error?.code === 'no_seats_available') return { status: 409, body: { ok: false, error: 'no_seats_available' } };
        return { status: 503, body: { ok: false, error: 'database_unavailable' } };
      }
    }
    if (req.method === 'GET' && eventRegistrationMatch) {
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(before)))
        return { status: 400, body: { ok: false, error: 'invalid_applicant_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.school_id) {
        return { status: 403, body: { ok: false, error: 'forbidden' } };
      }
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository.listEventApplicantsPage !== 'function' && (before !== null || typeof repository.listEventApplicants !== 'function')) {
        return { status: 503, body: { ok: false, error: 'applicant_read_unavailable' } };
      }
      try {
        if (typeof repository.listEventApplicantsPage === 'function') {
          const page = await repository.listEventApplicantsPage(eventRegistrationMatch[1], actor.school_id, actor.id, before);
          return { status: 200, body: { ok: true, ...page, viewer_id: actor.id } };
        }
        const applicants = await repository.listEventApplicants(eventRegistrationMatch[1], actor.school_id, actor.id);
        return { status: 200, body: { ok: true, applicants } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'DELETE' && eventCancellationMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      try {
        const cancelled = await repository.cancelEventRegistration(eventCancellationMatch[1], actor.id, actor.school_id);
        return cancelled ? { status: 200, body: { ok: true, status: 'cancelled' } }
          : { status: 404, body: { ok: false, error: 'registration_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && eventReviewMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 16 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const decision = input?.decision === 'approve' ? 'confirmed' : input?.decision === 'reject' ? 'rejected' : null;
      if (!decision) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      try {
        const updated = await repository.moderateEventRegistration(eventReviewMatch[1], eventReviewMatch[2], actor.id, actor.school_id, decision);
        return updated ? { status: 200, body: { ok: true, status: decision } }
          : { status: 404, body: { ok: false, error: 'registration_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && moderationMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (!['school_admin', 'council_member'].includes(actor.role)) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 64 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const status = input?.decision === 'approve' ? 'active' : input?.decision === 'reject' ? 'rejected' : null;
      if (!status) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      try {
        const updated = await repository.moderateListing(moderationMatch[1], actor.school_id, actor.id, status);
        return updated ? { status: 200, body: { ok: true, status } } : { status: 404, body: { ok: false, error: 'listing_not_found' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/messages/read') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 12 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (typeof input?.expected_account_id !== 'string' || !TARGET_ID.test(input.expected_account_id))
        return { status: 400, body: { ok: false, error: 'account_confirmation_required' } };
      if (input.expected_account_id.toLowerCase() !== actor.id.toLowerCase())
        return { status: 409, body: { ok: false, error: 'account_changed' } };
      const ids = input?.message_ids;
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !uuid.test(id))) {
        return { status: 400, body: { ok: false, error: 'invalid_message_ids' } };
      }
      if (typeof repository?.markMessagesRead !== 'function') return { status: 503, body: { ok: false, error: 'message_read_unavailable' } };
      try {
        const count = await repository.markMessagesRead(actor.id, actor.school_id, [...new Set(ids)]);
        return { status: 200, body: { ok: true, updated: count } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && readMessageMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      try {
        const updated = await repository.markMessageRead(actor.id, actor.school_id, readMessageMatch[1]);
        return updated ? { status: 200, body: { ok: true, is_read: true } } : { status: 404, body: { ok: false, error: 'message_not_found' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/messages/review-results') {
      const params = new URL(req.url || '/', 'http://localhost').searchParams, before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_review_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.listOwnMessageReviewResults !== 'function')
        return { status: 503, body: { ok: false, error: 'review_results_unavailable' } };
      try {
        const page = await repository.listOwnMessageReviewResults(actor.id, actor.school_id, before);
        return { status: 200, body: { ok: true, ...page, owner_id: actor.id } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/messages/pending') {
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before') || params.getAll('before').length > 1
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_pending_cursor' } };
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.listOwnPendingMessagesPage !== 'function')
        return { status: 503, body: { ok: false, error: 'pending_messages_unavailable' } };
      try {
        const page = await repository.listOwnPendingMessagesPage(actor.id, actor.school_id, before);
        return { status: 200, body: { ok: true, ...page, owner_id: actor.id } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/messages') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const page = params.get('page') ?? '0', peer = params.get('peer'), before = params.get('before'), listing = params.get('listing');
      if ([...params.keys()].some(key => !['page', 'peer', 'before', 'listing'].includes(key))
          || params.getAll('page').length > 1 || params.getAll('peer').length > 1 || params.getAll('before').length > 1 || params.getAll('listing').length > 1
          || !/^(0|[1-9]\d{0,4})$/.test(page) || Number(page) > 10000
          || (listing !== null && (!peer || (listing !== 'none' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(listing))))
          || (before !== null && (!parseMessageCursor(before) || Number(page) !== 0))
          || (peer !== null && (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(peer) || peer === actor.id)))
        return { status: 400, body: { ok: false, error: 'invalid_message_page' } };
      if (typeof repository?.listMessagesPage === 'function') {
        try {
          const result = await repository.listMessagesPage(actor.id, actor.school_id, { page: Number(page), peerId: peer, before, ...(listing !== null ? { listingId: listing === 'none' ? '' : listing } : {}) });
          return { status: 200, body: { ok: true, ...result } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      if (params.size) return { status: 503, body: { ok: false, error: 'message_pagination_unavailable' } };
      try { return { status: 200, body: { ok: true, messages: await repository.listMessages(actor.id, actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if ((req.method === 'GET' && pathname === '/api/v1/messages/moderation') || (req.method === 'PATCH' && pendingMessageReviewMatch)) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (req.method === 'GET') {
        const params = new URL(req.url || '/', 'http://localhost').searchParams;
        const before = params.get('after');
        if ([...params.keys()].some(key => key !== 'after') || params.getAll('after').length > 1
            || (before !== null && !parseMessageCursor(before)))
          return { status: 400, body: { ok: false, error: 'invalid_review_cursor' } };
        if (typeof repository?.listPendingMessages !== 'function') return { status: 503, body: { ok: false, error: 'message_review_unavailable' } };
        try {
          const rows = await repository.listPendingMessages(actor.school_id, ...(before === null ? [] : [before]));
          if (!Array.isArray(rows) || rows.length > 51) throw new Error('incomplete_review_queue');
          const hasMore = rows.length > 50;
          const nextCursor = hasMore ? formatMessageCursor(rows[49].cursor_micros, rows[49].id) : null;
          const messages = rows.slice(0, 50).map(({ cursor_micros, ...row }) => row);
          return { status: 200, body: { ok: true, messages, has_more: hasMore, next_cursor: nextCursor,
            ...(moderationAdvisor ? { advice_available: true } : {}) } };
        } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      }
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!['approve', 'reject'].includes(input?.decision)) return { status: 400, body: { ok: false, error: 'invalid_decision' } };
      if (typeof repository?.decidePendingMessage !== 'function') return { status: 503, body: { ok: false, error: 'message_review_unavailable' } };
      try {
        const updated = await repository.decidePendingMessage({ messageId: pendingMessageReviewMatch[1], schoolId: actor.school_id, reviewerId: actor.id, decision: input.decision });
        return updated ? { status: 200, body: { ok: true } } : { status: 404, body: { ok: false, error: 'pending_message_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && listingContactMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 8 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (typeof repository?.getListingContactRecipient !== 'function') return { status: 503, body: { ok: false, error: 'contact_unavailable' } };
      try {
        const receiver_id = await repository.getListingContactRecipient(listingContactMatch[1], actor.id, actor.school_id);
        if (!receiver_id) return { status: 404, body: { ok: false, error: 'listing_unavailable' } };
        const result = await submitMessage({ actor, input: { body: input?.body, receiver_id, listing_id: listingContactMatch[1] }, repository, review, safetyKey });
        const status = result.ok ? 201 : ['database_unavailable', 'safety_signal_unavailable', 'review_unavailable'].includes(result.code) || result.status === 'pending' ? 503
          : result.code === 'recipient_unavailable' ? 404 : result.code === 'rate_limited' ? 429 : 400;
        return { status, body: result.ok ? { ...result, peer_id: receiver_id } : result };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'POST' && pathname === '/api/v1/me/listings/lookup') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      let input;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } };
          chunks.push(chunk);
        }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const ids = input?.listing_ids;
      if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !TARGET_ID.test(id)))
        return { status: 400, body: { ok: false, error: 'invalid_listing_ids' } };
      if (typeof repository.lookupOwnActiveListingIds !== 'function')
        return { status: 503, body: { ok: false, error: 'own_listings_unavailable' } };
      try {
        const found = await repository.lookupOwnActiveListingIds(actor.id, actor.school_id, [...new Set(ids)]);
        if (!Array.isArray(found) || found.some(id => !ids.includes(id)))
          return { status: 503, body: { ok: false, error: 'own_listings_incomplete' } };
        return { status: 200, body: { ok: true, listing_ids: found } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/me/listings') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before'), summaryOnly = params.get('summary') === '1';
      if ([...params.keys()].some(key => !['before', 'summary'].includes(key) || params.getAll(key).length !== 1)
          || (params.has('summary') && !summaryOnly) || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_listing_cursor' } };
      if (summaryOnly ? typeof repository?.listOwnListingSummariesPage !== 'function'
          : typeof repository?.listOwnActiveListingIds !== 'function')
        return { status: 503, body: { ok: false, error: 'own_listings_unavailable' } };
      try {
        const listing_ids = before || summaryOnly ? [] : await repository.listOwnActiveListingIds(actor.id, actor.school_id);
        if (typeof repository.listOwnListingSummariesPage === 'function') {
          const page = await repository.listOwnListingSummariesPage(actor.id, actor.school_id, before);
          return { status: 200, body: { ok: true, ...(summaryOnly ? {} : { listing_ids }), ...page, owner_id: actor.id } };
        }
        if (before) return { status: 503, body: { ok: false, error: 'own_listings_unavailable' } };
        const listings = typeof repository.listOwnListingSummaries === 'function'
          ? await repository.listOwnListingSummaries(actor.id, actor.school_id) : [];
        return { status: 200, body: { ok: true, listing_ids, listings } };
      }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'DELETE' && schoolListingDeleteMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (actor?.role !== 'school_admin' || !actor.school_id || !actor.id) return { status: 403, body: { ok: false, error: 'forbidden' } };
      const suspensionBlock = await schoolRoleSuspensionGate(actor);
      if (suspensionBlock) return suspensionBlock;
      if (typeof repository?.getSchoolListingDeletionContext !== 'function' || typeof repository?.deleteSchoolListing !== 'function') {
        return { status: 503, body: { ok: false, error: 'listing_delete_unavailable' } };
      }
      let context;
      try { context = await repository.getSchoolListingDeletionContext({ schoolId: actor.school_id, actorId: actor.id, listingId: schoolListingDeleteMatch[1] }); }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      if (!context) return { status: 404, body: { ok: false, error: 'listing_unavailable' } };
      if (context.user_id !== actor.id) {
        if (!hasFreshConfirmation(identity, now())) {
          return { status: 403, body: { ok: false, error: 'fresh_authentication_required' } };
        }
      }
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 2 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (input?.confirmation !== 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ') return { status: 400, body: { ok: false, error: 'confirmation_required' } };
      try {
        const deleted = await repository.deleteSchoolListing({ schoolId: actor.school_id, actorId: actor.id, listingId: schoolListingDeleteMatch[1] });
        if (!deleted?.ok) return { status: deleted?.code === 'forbidden' ? 403 : 404, body: { ok: false, error: deleted?.code || 'listing_unavailable' } };
        let imageCleanup = deleted.media_cleanup ? 'queued' : 'not_needed';
        if (deleted.media_cleanup && typeof pendingImages?.delete === 'function' && typeof repository.finishPendingImageCleanup === 'function') {
          try {
            await pendingImages.delete(deleted.media_cleanup.object_key);
            if (await repository.finishPendingImageCleanup(deleted.media_cleanup.object_key, deleted.media_cleanup.claim_token, true)) imageCleanup = 'complete';
          } catch { /* The five-minute lease lets the pending-media janitor retry. */ }
        }
        return { status: 200, body: { ok: true, deleted: true, image_cleanup: imageCleanup } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    const ownListingStatus = pathname.match(/^\/api\/v1\/me\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    if (req.method === 'GET' && ownListingStatus) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository?.ownListingExists !== 'function') return { status: 503, body: { ok: false, error: 'own_listings_unavailable' } };
      try {
        const exists = await repository.ownListingExists(actor.id, ownListingStatus[1], actor.school_id);
        if (typeof exists !== 'boolean') throw new Error('invalid lookup');
        return { status: 200, body: { ok: true, owner_id: actor.id, exists } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'DELETE' && ownListingMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id || !['student', 'council_member', 'school_admin'].includes(actor.role))
        return { status: 403, body: { ok: false, error: 'school_profile_required' } };
      if (typeof repository?.deleteOwnListing !== 'function') return { status: 503, body: { ok: false, error: 'listing_delete_unavailable' } };
      try {
        const deleted = await repository.deleteOwnListing(actor.id, ownListingMatch[1], actor.school_id);
        if (!deleted) return { status: 404, body: { ok: false, error: 'listing_unavailable' } };
        let imageCleanup = deleted.media_cleanup ? 'queued' : 'not_needed';
        if (deleted.media_cleanup && typeof pendingImages?.delete === 'function'
            && typeof repository.finishPendingImageCleanup === 'function') {
          try {
            await pendingImages.delete(deleted.media_cleanup.object_key);
            if (await repository.finishPendingImageCleanup(deleted.media_cleanup.object_key, deleted.media_cleanup.claim_token, true)) imageCleanup = 'complete';
          } catch { /* The five-minute lease lets the pending-media janitor retry. */ }
        }
        return { status: 200, body: { ok: true, deleted: true, image_cleanup: imageCleanup } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'DELETE' && schoolIdeaDeleteMatch) {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'school_profile_required' } };
      if (typeof repository?.getSchoolIdeaDeletionContext !== 'function' || typeof repository?.deleteSchoolIdea !== 'function') {
        return { status: 503, body: { ok: false, error: 'idea_delete_unavailable' } };
      }
      let context;
      try { context = await repository.getSchoolIdeaDeletionContext({ ideaId: schoolIdeaDeleteMatch[1], schoolId: actor.school_id }); }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      if (!context) return { status: 404, body: { ok: false, error: 'idea_unavailable' } };
      if (context.user_id !== actor.id && actor.role !== 'school_admin') return { status: 403, body: { ok: false, error: 'forbidden' } };
      let input;
      try {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); }
        input = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { status: 400, body: { ok: false, error: 'invalid_json' } };
      if (context.user_id !== actor.id && input.confirmation !== 'УДАЛИТЬ ИДЕЮ ШКОЛЫ')
        return { status: 400, body: { ok: false, error: 'confirmation_required' } };
      if (input.expected_status !== undefined && (actor.role !== 'school_admin'
          || !['in_progress', 'done', 'rejected'].includes(input.expected_status)))
        return { status: 400, body: { ok: false, error: 'invalid_status' } };
      let deleted;
      try { deleted = await repository.deleteSchoolIdea({ ideaId: schoolIdeaDeleteMatch[1], actorId: actor.id, schoolId: actor.school_id,
        ...(input.expected_status ? { expectedStatus: input.expected_status } : {}) }); }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
      if (!deleted?.ok) return { status: deleted?.code === 'forbidden' ? 403 : deleted?.code === 'idea_status_changed' ? 409 : 404, body: { ok: false, error: deleted?.code || 'idea_unavailable' } };
      let imageCleanup = deleted.media_cleanup?.length ? 'queued' : 'not_needed';
      if (deleted.media_cleanup?.length && typeof pendingImages?.delete === 'function'
          && typeof repository.finishPendingImageCleanup === 'function') {
        let complete = true;
        for (const media of deleted.media_cleanup) {
          try {
            await pendingImages.delete(media.object_key);
            if (!await repository.finishPendingImageCleanup(media.object_key, media.claim_token, true)) complete = false;
          } catch { complete = false; }
        }
        imageCleanup = complete ? 'complete' : 'queued';
      }
      return { status: 200, body: { ok: true, deleted: true, image_cleanup: imageCleanup } };
    }
    const favoriteMatch = pathname.match(/^\/api\/v1\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/favorite$/i);
    if (req.method === 'POST' && pathname === '/api/v1/favorites/lookup') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      let input;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } };
          chunks.push(chunk);
        }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      const ids = input?.listing_ids;
      if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))
        return { status: 400, body: { ok: false, error: 'invalid_listing_ids' } };
      if (typeof repository.lookupFavoriteIds !== 'function')
        return { status: 503, body: { ok: false, error: 'favorite_read_unavailable' } };
      try {
        const found = await repository.lookupFavoriteIds(actor.id, actor.school_id, [...new Set(ids)]);
        if (!Array.isArray(found) || found.some(id => !ids.includes(id)))
          return { status: 503, body: { ok: false, error: 'favorite_read_incomplete' } };
        return { status: 200, body: { ok: true, favorite_ids: found } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/favorites') {
      let identity;
      try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor;
      try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.id || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository.listFavoriteIds !== 'function') return { status: 503, body: { ok: false, error: 'favorite_read_unavailable' } };
      try { return { status: 200, body: { ok: true, favorite_ids: await repository.listFavoriteIds(actor.id, actor.school_id) } }; }
      catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (favoriteMatch && ['PUT', 'DELETE'].includes(req.method)) {
      let identity;
      try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor;
      try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      if (typeof repository.setFavorite !== 'function') return { status: 503, body: { ok: false, error: 'favorite_write_unavailable' } };
      try {
        const favorited = await repository.setFavorite(actor.id, favoriteMatch[1], req.method === 'PUT', actor.school_id);
        if (!favorited) return { status: 404, body: { ok: false, error: 'listing_not_found' } };
        return { status: 200, body: { ok: true, listing_id: favoriteMatch[1], favorited: req.method === 'PUT' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'PATCH' && pathname === '/api/v1/me') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let input;
      try { const chunks = []; let bytes = 0; for await (const chunk of req) { bytes += chunk.length; if (bytes > 4 * 1024) return { status: 413, body: { ok: false, error: 'request_too_large' } }; chunks.push(chunk); } input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
      if (typeof input?.expected_revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.expected_revision))
        return { status: 400, body: { ok: false, error: 'invalid_profile_revision' } };
      const first_name = typeof input?.first_name === 'string' ? input.first_name.trim() : '';
      const last_name = typeof input?.last_name === 'string' ? input.last_name.trim() : '';
      let currentProfile;
      if (input?.person_type == null || input?.staff_position == null || input?.class_name == null) {
        try { currentProfile = await resolveActor(identity); } catch { currentProfile = null; }
      }
      const person_type = input?.person_type ?? currentProfile?.person_type ?? 'student';
      const staff_position = typeof input?.staff_position === 'string' ? input.staff_position.trim() : (currentProfile?.staff_position ?? '');
      const class_name = typeof input?.class_name === 'string' ? input.class_name.trim().toUpperCase().replace(/\s+/gu, '')
        : (currentProfile?.class_name ?? '');
      const validName = value => value.length >= 1 && value.length <= 60 && !/[<>\u0000-\u001f]/u.test(value);
      if (!validName(first_name) || !validName(last_name) || !['student', 'school_staff', 'parent'].includes(person_type)
          || (person_type === 'student' && !isSchoolClassName(class_name))
          || (person_type !== 'student' && class_name !== '')
          || (person_type === 'school_staff' && (staff_position.length < 1 || staff_position.length > 100 || /[<>\u0000-\u001f]/u.test(staff_position)))
          || (person_type !== 'school_staff' && staff_position !== '')) {
        return { status: 400, body: { ok: false, error: 'invalid_profile_identity' } };
      }
      if (typeof repository?.updateOwnProfileIdentity !== 'function') return { status: 503, body: { ok: false, error: 'profile_update_unavailable' } };
      try {
        const profile = await repository.updateOwnProfileIdentity(identity.issuer, identity.subject,
          { first_name, last_name, class_name, person_type, staff_position,
            ...(input.expected_revision ? { expected_revision: input.expected_revision } : {}) });
        if (profile?.conflict) return { status: 409, body: { ok: false, error: 'profile_changed' } };
        return profile ? { status: 200, body: { ok: true, profile: { ...profile, profile_revision: profileIdentityRevision(profile) } } }
          : { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method === 'GET' && pathname === '/api/v1/me') {
      let identity;
      try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor;
      try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      return { status: 200, body: { ok: true, profile: { ...actor, profile_revision: profileIdentityRevision(actor) } } };
    }
    if (req.method === 'GET' && pathname === '/api/v1/listings') {
      // Match the source FAM board policy: active listings are visible only
      // to signed-in profiles from the same school. Guests receive an empty
      // feed so the UI can show its login prompt without leaking school data.
      let identity;
      try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 200, body: { ok: true, listings: [] } };
      let actor;
      try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor?.school_id) return { status: 200, body: { ok: true, listings: [] } };
      if (typeof repository.listActiveListings !== 'function') {
        return { status: 503, body: { ok: false, error: 'listing_read_unavailable' } };
      }
      try {
        const params = new URL(req.url || '/', 'http://localhost').searchParams;
        const allowed = new Set(['page', 'q', 'category', 'view', 'before']);
        if ([...params.keys()].some(key => !allowed.has(key) || params.getAll(key).length !== 1)) {
          return { status: 400, body: { ok: false, error: 'invalid_listing_page' } };
        }
        const rawPage = params.get('page') ?? '0', search = params.get('q') ?? '';
        const category = params.get('category') ?? 'Все', view = params.get('view') ?? 'all', before = params.get('before');
        if (!/^(0|[1-9]\d{0,4})$/.test(rawPage) || Number(rawPage) > 10000 || search.length > 120
            || !['Все','Вещи','Услуги','Творчество','Учёба','Афиша'].includes(category)
            || !['all','favorites'].includes(view) || (before !== null && (!parseMessageCursor(before) || Number(rawPage) !== 0))) {
          return { status: 400, body: { ok: false, error: 'invalid_listing_page' } };
        }
        if (typeof repository.listActiveListingsPage === 'function') {
          if (view === 'favorites' && !actor.id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
          const result = await repository.listActiveListingsPage(actor.school_id, {
            page: Number(rawPage), search, category, before, favoriteUserId: view === 'favorites' ? actor.id : null,
          });
          return { status: 200, body: { ok: true, ...result } };
        }
        if ([...params.keys()].length) return { status: 503, body: { ok: false, error: 'listing_read_unavailable' } };
        const listings = await repository.listActiveListings(actor.school_id);
        return { status: 200, body: { ok: true, listings } };
      } catch {
        return { status: 503, body: { ok: false, error: 'database_unavailable' } };
      }
    }
    if (req.method === 'GET' && pathname === '/api/v1/me/ideas') {
      let identity; try { identity = await authenticate(req); } catch { identity = null; }
      if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
      let actor; try { actor = await resolveActor(identity); } catch { actor = null; }
      if (!actor || typeof actor.id !== 'string' || !actor.school_id) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
      const params = new URL(req.url || '/', 'http://localhost').searchParams;
      const before = params.get('before');
      if ([...params.keys()].some(key => key !== 'before' || params.getAll(key).length !== 1)
          || (before !== null && !parseMessageCursor(before)))
        return { status: 400, body: { ok: false, error: 'invalid_idea_cursor' } };
      if (typeof repository?.listOwnIdeasPage !== 'function' && (before || typeof repository?.listOwnIdeas !== 'function'))
        return { status: 503, body: { ok: false, error: 'ideas_unavailable' } };
      try {
        if (typeof repository.listOwnIdeasPage === 'function') {
          const page = await repository.listOwnIdeasPage(actor.id, actor.school_id, before);
          return { status: 200, body: { ok: true, ...page, owner_id: actor.id } };
        }
        const ideas = await repository.listOwnIdeas(actor.id, actor.school_id);
        return { status: 200, body: { ok: true, ideas: Array.isArray(ideas) ? ideas.slice(0, 50) : [] } };
      } catch { return { status: 503, body: { ok: false, error: 'database_unavailable' } }; }
    }
    if (req.method !== 'POST') return { status: 405, body: { ok: false, error: 'method_not_allowed' } };
    if (!['/api/v1/listings', '/api/v1/ideas', '/api/v1/messages'].includes(pathname)) return { status: 404, body: { ok: false, error: 'not_found' } };

    let identity;
    try { identity = await authenticate(req); } catch { identity = null; }
    if (!identity) return { status: 401, body: { ok: false, error: 'unauthorized' } };
    let actor;
    try { actor = await resolveActor(identity); } catch { actor = null; }
    if (!actor) return { status: 403, body: { ok: false, error: 'profile_unavailable' } };
    let input;
    try {
      const chunks = []; let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > MAX_CONTENT_SUBMISSION_BYTES) return { status: 413, body: { ok: false, error: 'request_too_large' } };
        chunks.push(chunk);
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
    const result = pathname === '/api/v1/ideas'
      ? await submitIdea({ actor, input, repository, review, safetyKey })
      : pathname === '/api/v1/messages'
        ? await submitMessage({ actor, input, repository, review, safetyKey })
        : await submitListing({ actor, input, repository, review, safetyKey });
    const status = result.ok ? 201
      : ['database_unavailable', 'safety_signal_unavailable', 'review_unavailable'].includes(result.code) || result.status === 'pending' ? 503
        : result.code === 'forbidden' ? 403
          : result.code === 'recipient_unavailable' ? 404 : result.code === 'submission_conflict' ? 409 : result.code === 'rate_limited' ? 429 : 400;
    return { status, body: result };
  };
}
