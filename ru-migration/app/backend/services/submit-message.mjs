import { reviewText } from '../policies/review-text.mjs';
import { recordLocalSafetySignal } from '../policies/safety-signal.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function submitMessage({ actor, input, repository, review, safetyKey }) {
  if (!actor || typeof actor.id !== 'string' || !actor.id) return { ok: false, code: 'unauthenticated' };
  if (typeof actor.school_id !== 'string' || !actor.school_id.trim()) return { ok: false, code: 'school_required' };
  if (!input || typeof input.body !== 'string' || typeof input.receiver_id !== 'string') return { ok: false, code: 'invalid_message' };
  const submissionId = input.submission_id;
  if (submissionId !== undefined && (typeof submissionId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(submissionId)))
    return { ok: false, code: 'invalid_message' };
  const submission = submissionId ? { submission_id: submissionId } : {};
  const body = input.body.trim();
  const receiverId = input.receiver_id;
  const listingId = input.listing_id == null ? '' : input.listing_id;
  if (!body || body.length > 1000 || !UUID_RE.test(receiverId) || receiverId === actor.id
      || (listingId && !UUID_RE.test(listingId))) {
    return { ok: false, code: 'invalid_message' };
  }
  const decision = await reviewText(body, { review });
  try {
    await recordLocalSafetySignal({ actor, targetId: receiverId, sourceKind: 'message', sourceOrigin: 'messages',
      localFlag: decision.local_flag, text: body, safetyKey, repository });
  } catch (error) {
    return { ok: false, code: error?.code === 'rate_limited' ? 'rate_limited' : 'safety_signal_unavailable', status: decision.action };
  }
  if (decision.action === 'reject') return { ok: false, code: decision.reason_code || 'rejected', status: 'rejected' };
  if (decision.action === 'pending') {
    if (typeof repository?.createPendingMessage !== 'function') return { ok: false, code: 'review_unavailable', status: 'pending' };
    try {
      const pending = await repository.createPendingMessage({ ...submission, sender_id: actor.id, receiver_id: receiverId, school_id: actor.school_id, listing_id: listingId, body });
      if (pending?.code === 'submission_conflict') return { ok: false, code: pending.code };
      if (!pending || typeof pending.id !== 'string') return { ok: false, code: 'database_unavailable', status: 'pending' };
      return { ok: true, status: pending.status === 'approved' ? 'approved' : 'pending', id: pending.id };
    } catch (error) {
      if (error?.code === 'recipient_unavailable') return { ok: false, code: 'recipient_unavailable' };
      if (error?.code === 'rate_limited') return { ok: false, code: 'rate_limited' };
      return { ok: false, code: 'database_unavailable', status: 'pending' };
    }
  }
  if (!repository || typeof repository.createMessage !== 'function') return { ok: false, code: 'database_unavailable' };
  try {
    const message = await repository.createMessage({ ...submission, sender_id: actor.id, receiver_id: receiverId, school_id: actor.school_id, listing_id: listingId, body });
    if (['recipient_unavailable','rate_limited','submission_conflict'].includes(message?.code)) {
      return { ok: false, code: message.code };
    }
    if (!message || typeof message.id !== 'string') return { ok: false, code: 'database_unavailable' };
    return { ok: true, status: message.status === 'pending' ? 'pending' : 'approved', id: message.id };
  } catch (error) {
    if (error?.code === 'recipient_unavailable') return { ok: false, code: 'recipient_unavailable' };
    if (error?.code === 'rate_limited') return { ok: false, code: 'rate_limited' };
    return { ok: false, code: 'database_unavailable' };
  }
}
