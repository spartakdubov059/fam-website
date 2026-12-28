// Disposable synthetic preview only. Never used by the production runtime.
import { randomUUID } from 'node:crypto';
import { parseMessageCursor, formatMessageCursor } from '../../app/backend/services/message-page-cursor.mjs';
import { parseEventReviewCursor, formatEventReviewCursor } from '../../app/backend/services/event-review-cursor.mjs';
import { projectSchoolPollResults } from '../../app/backend/policies/school-poll-results.mjs';
import { isPrivateAccountMediaKey } from '../../app/backend/media/account-media-keys.mjs';
import { profileIdentityRevision } from '../../app/backend/services/profile-identity-revision.mjs';

export function createPreviewRepository() {
  const schoolReports = new Map(), schoolAgentIdeas = new Map(), messageReviews = new Map(), schoolAudit = [];
  const listings = new Map(), uploads = new Map(), favorites = new Set(), messages = new Map(), pendingMessages = new Map(), ideas = new Map(), announcements = new Map(), polls = new Map(), readStates = new Map(), registrations = new Map(), profileRequests = new Map(), avatarReviews = new Map();
  const profiles = new Map([
    ['student', { id: '11111111-1111-4111-8111-111111111111', role: 'student', first_name: 'Тест', last_name: 'Ученик' }],
    ['second', { id: '22222222-2222-4222-8222-222222222222', role: 'student', first_name: 'Второй', last_name: 'Ученик' }],
    ['admin', { id: '33333333-3333-4333-8333-333333333333', role: 'school_admin', first_name: 'Тест', last_name: 'Администратор' }],
    ['council', { id: '44444444-4444-4444-8444-444444444444', role: 'council_member', first_name: 'Тест', last_name: 'Совет' }],
  ].map(([key, p]) => [key, { ...p, school_id: 'synthetic-school', class_name: '8А', active: true,
    person_type: 'student', staff_position: '', staff_verification_status: 'not_required' }]));
  const deletionClaims = new Map(), staffVerificationAudit = [];
  const byId = id => [...profiles.values()].find(p => p.id === id);
  const audit = (school, actor, target, action) => {
    schoolAudit.push({ school_id: school, actor: actor.slice(0, 8), target: target.slice(0, 8),
      action, created_at: new Date().toISOString() });
    if (schoolAudit.length > 200) schoolAudit.shift();
  };
  const reviewer = (id, school) => ['school_admin','council_member'].includes(byId(id)?.role) && byId(id)?.school_id === school;
  const project = row => ({ id: row.id, title: row.title, description: row.description, category: row.category,
    price_text: row.price_text, is_event: row.is_event, event_date: row.event_date, event_time: row.event_time,
    event_type: row.event_type, max_seats: row.max_seats, created_at: row.created_at,
    photo_url: row.image_key && row.photo_status === 'approved' ? '/api/v1/listings/' + row.id + '/photo' : null });
  // Stable cursor ordering for the bounded in-memory preview.
  function pageRows(rows, before, limit, page = 0) {
    const cursor = before === null ? null : parseMessageCursor(before);
    if (before !== null && !cursor) throw Error('invalid cursor');
    const micros = row => BigInt(Date.parse(row.created_at)) * 1000n;
    const sorted = rows.sort((a,b) => Number(micros(b) - micros(a)) || b.id.localeCompare(a.id))
      .filter(r => !cursor || micros(r) < BigInt(cursor.micros)
        || (micros(r) === BigInt(cursor.micros) && r.id < cursor.id));
    const selected = sorted.slice(page * limit, (page + 1) * limit), hasMore = sorted.length > (page + 1) * limit;
    const last = selected.at(-1);
    return { rows: selected, has_more: hasMore, next_cursor: hasMore && last ? formatMessageCursor(String(micros(last)), last.id) : null };
  }
  function pollPage(school, user, before) {
    const page = pageRows([...polls.values()].filter(r => r.school_id === school
      && Date.parse(r.closes_at) > Date.now() - 7 * 86400000), before, 3);
    const projected = page.rows.map(r => {
      const myVote = r.votes.get(user), counts = r.options.map((_, choice_index) => ({
        choice_index, votes: [...r.votes.values()].filter(v => v === choice_index).length }));
      const result = projectSchoolPollResults({ rows: counts, optionCount: r.options.length, myVote, closesAt: r.closes_at });
      return { id: r.id, question: r.question, options: r.options, closes_at: r.closes_at,
        my_vote: myVote ?? null, total_votes: result.totalVotes, counts: result.counts };
    });
    return { polls: projected, next_cursor: page.next_cursor };
  }
  const key = (user, listing) => user + ':' + listing;
  // Validate the entire inventory before claiming any object for cleanup.
  function claimLinkedImages(owner, keys) {
    if (new Set(keys).size !== keys.length || keys.some(k => !isPrivateAccountMediaKey(k, owner)
        || uploads.get(k)?.user !== owner || uploads.get(k)?.status !== 'linked')) throw Error('unverified media ownership');
    return keys.map(object_key => {
      const claim_token = randomUUID();
      Object.assign(uploads.get(object_key), { status: 'deleting', claim_token });
      return { object_key, claim_token };
    });
  }
  function removeListing(row) {
    const cleanup = claimLinkedImages(row.user_id, row.image_key ? [row.image_key] : []);
    listings.delete(row.id);
    for (const item of favorites) if (item.endsWith(':' + row.id)) favorites.delete(item);
    for (const [id, r] of registrations) if (r.event_id === row.id) registrations.delete(id);
    return { id: row.id, media_cleanup: cleanup[0] ?? null };
  }
  const quota = new Map();
  function take(user, action, limit, ms) {
    const k = key(user, action), now = Date.now(), q = (quota.get(k) || []).filter(t => now - t < ms);
    if (q.length >= limit) return false;
    q.push(now); quota.set(k, q); return true;
  }
  const repo = {
    profiles,
    async updateOwnProfileIdentity(issuer, subject, fields) {
      if (issuer !== 'https://synthetic.invalid' || !fields || !['student', 'school_staff', 'parent'].includes(fields.person_type)
          || typeof fields.expected_revision !== 'string' || !/^[a-f0-9]{64}$/.test(fields.expected_revision))
        throw new TypeError('invalid synthetic profile update');
      const current = profiles.get(subject);
      if (!current?.active) return null;
      if (profileIdentityRevision(current) !== fields.expected_revision) return { conflict: true };
      const staffPosition = fields.person_type === 'school_staff' ? fields.staff_position : '';
      const verification = fields.person_type !== 'school_staff' ? 'not_required'
        : current.person_type !== 'school_staff' || current.staff_position !== staffPosition ? 'pending'
          : current.staff_verification_status;
      Object.assign(current, { first_name: fields.first_name, last_name: fields.last_name,
        class_name: fields.person_type === 'student' ? fields.class_name : '', person_type: fields.person_type,
        staff_position: staffPosition, staff_verification_status: verification });
      return { ...current };
    },
    async listPendingSchoolStaffVerifications(schoolId, after = null) {
      return [...profiles.values()].filter(p => p.active && p.school_id === schoolId && p.person_type === 'school_staff'
        && p.staff_verification_status === 'pending' && (!after || p.id > after))
        .sort((a, b) => a.id.localeCompare(b.id)).slice(0, 51)
        .map(p => ({ user_id: p.id, first_name: p.first_name, last_name: p.last_name, staff_position: p.staff_position }));
    },
    async reviewSchoolStaffVerification({ userId, schoolId, reviewerId, decision }) {
      const reviewer = byId(reviewerId), target = byId(userId);
      if (!['approved', 'rejected'].includes(decision) || userId.toLowerCase() === reviewerId.toLowerCase()
          || !reviewer?.active || reviewer.role !== 'school_admin' || reviewer.school_id !== schoolId
          || !target?.active || target.school_id !== schoolId || target.person_type !== 'school_staff'
          || target.staff_verification_status !== 'pending') return false;
      target.staff_verification_status = decision;
      staffVerificationAudit.push({ userId, schoolId, reviewerId, decision, at: new Date().toISOString() });
      return true;
    },
    // Disposable preview only. Production uses the transactional YDB repository.
    async listAccountMediaKeys(userId) {
      return [...uploads].filter(([, row]) => row.user === userId).map(([objectKey]) => objectKey);
    },
    async beginAccountDeletion({ issuer, subject, userId }) {
      const p = profiles.get(subject);
      if (issuer !== 'https://synthetic.invalid' || !p?.active || p.id !== userId)
        return { ok: false, code: 'profile_unavailable' };
      if (p.role === 'school_admin' && ![...profiles.values()].some(other =>
        other.id !== userId && other.active && other.school_id === p.school_id && other.role === 'school_admin'))
        return { ok: false, code: 'last_school_admin' };
      const claim_token = randomUUID();
      p.active = false;
      deletionClaims.set(userId, { issuer, subject, claim_token, school_id: p.school_id });
      return { ok: true, claim_token };
    },
    async restoreAccountAfterDeletionFailure({ issuer, subject, userId, claimToken }) {
      const claim = deletionClaims.get(userId), p = profiles.get(subject);
      if (!claim || claim.issuer !== issuer || claim.subject !== subject || claim.claim_token !== claimToken
          || p?.id !== userId || p.active) return false;
      p.active = true; deletionClaims.delete(userId); return true;
    },
    async finishAccountDeletion({ issuer, subject, userId, schoolId, claimToken }) {
      const claim = deletionClaims.get(userId), p = profiles.get(subject);
      if (!claim || claim.issuer !== issuer || claim.subject !== subject || claim.claim_token !== claimToken
          || claim.school_id !== schoolId || p?.id !== userId || p.active) return { ok: false };
      const ownedListings = new Set([...listings].filter(([, r]) => r.user_id === userId).map(([id]) => id));
      for (const id of ownedListings) listings.delete(id);
      for (const item of favorites) {
        const [owner, listing] = item.split(':');
        if (owner === userId || ownedListings.has(listing)) favorites.delete(item);
      }
      for (const collection of [messages, pendingMessages]) for (const [id, r] of collection)
        if (r.sender_id === userId || r.receiver_id === userId || ownedListings.has(r.listing_id)) collection.delete(id);
      for (const [id, r] of messageReviews) if (r.sender_id === userId) messageReviews.delete(id);
      for (const [id, r] of registrations)
        if (r.user_id === userId || ownedListings.has(r.event_id)) registrations.delete(id);
      for (const [id, r] of ideas) if (r.user_id === userId) ideas.delete(id);
      for (const [id, r] of avatarReviews) if (r.user_id === userId) avatarReviews.delete(id);
      for (const [id, r] of profileRequests) if (r.subject === subject) profileRequests.delete(id);
      for (const [id, r] of announcements) if (r.author_id === userId) announcements.delete(id);
      for (const [id, r] of polls) {
        if (r.author_id === userId) polls.delete(id); else r.votes.delete(userId);
      }
      for (const [id, r] of uploads) if (r.user === userId) uploads.delete(id);
      for (const k of quota.keys()) if (k.startsWith(userId + ':')) quota.delete(k);
      readStates.delete(userId);
      repo.purgePreviewRoleData?.(issuer, subject, userId);
      repo.purgePreviewSuspensionData?.(issuer, subject, userId);
      profiles.delete(subject); deletionClaims.delete(userId);
      return { ok: true, deleted: true };
    },
    async getSchoolById(id) { return id === 'synthetic-school' ? { id, name: 'Тестовая школа' } : null; },
    async createSchoolProfileRequest(record) {
      if (record.school_id !== 'synthetic-school' || record.issuer !== 'https://synthetic.invalid'
        || !/^new-[a-f0-9]{32}$/.test(record.subject) || profiles.has(record.subject)) return { ok: false, code: 'profile_exists' };
      const prior = [...profileRequests.values()].find(r => r.subject === record.subject && r.status === 'pending');
      if (prior) return { ok: true, status: 'pending', request_id: prior.request_id };
      if (profileRequests.size >= 50) throw Error('request capacity reached');
      const request_id = randomUUID();
      profileRequests.set(request_id, { ...record, request_id, status: 'pending', created_at: new Date().toISOString() });
      return { ok: true, status: 'pending', request_id };
    },
    async getSchoolProfileRequest(issuer, subject) {
      const row = [...profileRequests.values()].find(r => r.issuer === issuer && r.subject === subject);
      return row ? { request_id: row.request_id, school_id: row.school_id, status: row.status, created_at: row.created_at } : null;
    },
    async listPendingSchoolProfileRequests(school, after = null) {
      return [...profileRequests.values()].filter(r => r.school_id === school && r.status === 'pending')
        .map(r => ({ request_id: r.request_id, first_name: r.first_name, last_name: r.last_name,
          class_name: r.class_name, person_type: r.person_type, staff_position: r.staff_position,
          created_at: r.created_at, cursor_micros: String(BigInt(Date.parse(r.created_at)) * 1000n) }))
        .filter(r => !after || BigInt(r.cursor_micros) < BigInt(parseMessageCursor(after)?.micros ?? '0')
          || (r.cursor_micros === parseMessageCursor(after)?.micros && r.request_id < parseMessageCursor(after)?.id)).slice(0,51);
    },
    async reviewSchoolProfileRequest(id, school, reviewerId, decision) {
      const r = profileRequests.get(id), actor = byId(reviewerId);
      if (actor?.role !== 'school_admin' || actor.school_id !== school || !r || r.school_id !== school
        || r.status !== 'pending' || profiles.has(r.subject) || !['approve','reject'].includes(decision)) return false;
      if (decision === 'approve') profiles.set(r.subject, { id: randomUUID(), school_id: school, role: 'student', active: true,
        first_name: r.first_name, last_name: r.last_name, class_name: r.class_name, person_type: r.person_type,
        staff_position: r.staff_position, staff_verification_status: r.person_type === 'school_staff' ? 'pending' : 'not_required' });
      r.status = decision === 'approve' ? 'approved' : 'rejected';
      r.first_name = ''; r.last_name = ''; r.class_name = ''; r.staff_position = ''; return true;
    },
    async findAvatarReviewSubmission({ userId, schoolId, imageKey }) {
      const row = [...avatarReviews.values()].find(r => r.user_id === userId && r.school_id === schoolId && r.image_key === imageKey);
      return row ? { id: row.id, status: row.status } : null;
    },
    async createAvatarReview({ userId, schoolId, imageKey }) {
      const actor = byId(userId), upload = uploads.get(imageKey);
      if (!actor?.active || actor.school_id !== schoolId || upload?.user !== userId || upload.status !== 'pending') return null;
      const previous = [...avatarReviews.values()].find(r => r.user_id === userId && r.status === 'pending');
      if (previous) return previous.image_key === imageKey && previous.school_id === schoolId ? { id: previous.id } : null;
      if (avatarReviews.size >= 100 || !take(userId, 'listing', 5, 3600000)) return { code: 'rate_limited' };
      const id = randomUUID();
      avatarReviews.set(id, { id, user_id: userId, school_id: schoolId, image_key: imageKey,
        status: 'pending', created_at: new Date().toISOString() });
      upload.status = 'linked';
      return { id };
    },
    async listPendingAvatarReviewsPage(schoolId, before = null) {
      const result = pageRows([...avatarReviews.values()].filter(r => r.school_id === schoolId && r.status === 'pending'), before, 100);
      return { requests: result.rows.map(r => ({ id: r.id, user_id: r.user_id, created_at: r.created_at,
        photo_url: '/api/v1/avatars/' + r.id + '/photo' })), has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async getAvatarReview(id) { return avatarReviews.get(id) || null; },
    async isCurrentAvatar(id) {
      const row = avatarReviews.get(id);
      return row?.status === 'approved' && byId(row.user_id)?.avatar_url === '/api/v1/avatars/' + id + '/photo';
    },
    async moderateAvatarReview(id, schoolId, reviewerId, decision) {
      const row = avatarReviews.get(id), actor = byId(reviewerId), owner = row && byId(row.user_id);
      if (!actor?.active || !reviewer(reviewerId, schoolId) || !owner?.active || owner.school_id !== schoolId
        || !row || row.school_id !== schoolId || row.status !== 'pending' || row.user_id === reviewerId
        || !['approved','rejected'].includes(decision)) return false;
      const upload = uploads.get(row.image_key);
      if (!upload || upload.user !== row.user_id || upload.status !== 'linked') return false;
      if (decision === 'approved') owner.avatar_url = '/api/v1/avatars/' + id + '/photo';
      else upload.status = 'pending';
      row.status = decision;
      return true;
    },
    async getActiveAccountSuspension() { return null; },
    async recordSafetySignal() { return false; }, // unsupported signals must fail closed
    async reserveImageUpload(user) { return take(user, 'image', 5, 3600000); },
    async registerPendingImage(user, objectKey) {
      if (!objectKey.startsWith('pending/' + user + '/') || uploads.has(objectKey)) throw Error('invalid upload');
      uploads.set(objectKey, { user, status: 'pending' }); return true;
    },
    async registerPendingImageReplay(user, objectKey) {
      const row = uploads.get(objectKey);
      if (row) return row.user === user && row.status === 'pending';
      return repo.registerPendingImage(user, objectKey);
    },
    async finishPendingImageCleanup(objectKey, claimToken, deleted) {
      const row = uploads.get(objectKey);
      if (row?.status !== 'deleting' || row.claim_token !== claimToken) return false;
      if (deleted) uploads.delete(objectKey);
      else { row.status = 'pending'; delete row.claim_token; }
      return true;
    },
    async ownListingExists(user, id, school) {
      const row = listings.get(id); return Boolean(row && row.user_id === user && row.school_id === school);
    },
    async deleteOwnListing(user, id, school) {
      const row = listings.get(id);
      return row && row.user_id === user && row.school_id === school ? removeListing(row) : null;
    },
    async getSchoolListingDeletionContext({ schoolId, listingId }) {
      const row = listings.get(listingId);
      return row?.school_id === schoolId ? { user_id: row.user_id, school_id: schoolId, category: row.category } : null;
    },
    async deleteSchoolListing({ schoolId, actorId, listingId }) {
      const actor = byId(actorId), row = listings.get(listingId);
      if (!actor?.active || actor.role !== 'school_admin' || actor.school_id !== schoolId)
        return { ok: false, code: 'forbidden' };
      if (!row || row.school_id !== schoolId) return { ok: false, code: 'listing_unavailable' };
      const removed = removeListing(row);
      audit(schoolId, actorId, listingId, 'listing_removed');
      return { ok: true, ...removed };
    },
    async getSchoolAdminOverview(school) {
      if (!school) throw Error('invalid school scope');
      const users = [...profiles.values()].filter(p => p.active && p.school_id === school)
        .sort((a,b) => a.role.localeCompare(b.role) || a.first_name.localeCompare(b.first_name)).slice(0,100)
        .map(({ id, role, first_name, last_name, class_name }) => ({ id, role, first_name, last_name, class_name, created_at: null }));
      const rows = [...listings.values()].filter(r => r.school_id === school)
        .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0,100)
        .map(({ id, title, description, price_text, category, user_id, status, is_event, event_date, created_at, photo_status }) => ({
          id, title, description, price_text, category, user_id, status, is_event, event_date, created_at, photo_status,
          moderation_status: status === 'rejected' || photo_status === 'rejected' ? 'rejected' : status === 'pending' ? 'pending' : 'approved',
          city: null }));
      const suspensions = typeof repo.listActiveAccountSuspensions === 'function'
        ? (await repo.listActiveAccountSuspensions(school)).map(({ suspension_id, target_id, target_role, duration_hours, reason, expires_at, created_at }) =>
          ({ id: suspension_id, target_id, target_role, duration_hours, reason, expires_at, created_at })) : [];
      return { users, listings: rows, audit: schoolAudit.filter(r => r.school_id === school).slice(-20).reverse()
        .map(({ actor, target, action, created_at }) => ({ actor, target, action, created_at })),
        deletion_requests: [], suspensions };
    },
    async getSchoolIdeaDeletionContext({ ideaId, schoolId }) {
      const row = ideas.get(ideaId);
      return row?.school_id === schoolId ? { user_id: row.user_id, school_id: schoolId } : null;
    },
    async deleteSchoolIdea({ ideaId, actorId, schoolId, expectedStatus }) {
      const actor = byId(actorId), row = ideas.get(ideaId);
      if (!actor?.active || actor.school_id !== schoolId) return { ok: false, code: 'forbidden' };
      if (!row || row.school_id !== schoolId) return { ok: false, code: 'idea_unavailable' };
      if (row.user_id !== actorId && actor.role !== 'school_admin') return { ok: false, code: 'forbidden' };
      if (expectedStatus !== undefined && (actor.role !== 'school_admin' || row.admin_status !== expectedStatus || row.ai_status !== 'approved'))
        return { ok: false, code: 'idea_status_changed' };
      const media_cleanup = claimLinkedImages(row.user_id, row.image_keys || []);
      ideas.delete(ideaId);
      return { ok: true, own: row.user_id === actorId, media_cleanup };
    },
    async createListing(input) {
      const id = input.submission_id || randomUUID(), old = listings.get(id);
      if (old) return old.user_id === input.user_id && Object.keys(input).every(k => old[k] === input[k])
        ? { id } : { code: 'submission_conflict' };
      if (listings.size >= 300 || !take(input.user_id, 'listing', 5, 3600000)) return { code: 'rate_limited' };
      if (input.image_key) {
        const upload = uploads.get(input.image_key);
        if (!upload || upload.user !== input.user_id || upload.status !== 'pending') throw Error('invalid image');
        upload.status = 'linked';
      }
      listings.set(id, { ...input, id, created_at: new Date().toISOString() }); return { id };
    },
    async listActiveListings(school) { return [...listings.values()].filter(r => r.school_id === school && r.status === 'active').reverse().map(project); },
    async listActiveListingsPage(school, { page = 0, search = '', category = 'Все', favoriteUserId = null, before = null } = {}) {
      if (!school || !Number.isSafeInteger(page) || page < 0 || page > 10000
          || typeof search !== 'string' || search.length > 120 || !['Все','Вещи','Услуги','Творчество','Учёба','Афиша'].includes(category)
          || (before !== null && (!parseMessageCursor(before) || page !== 0))) throw Error('invalid listing page');
      const term = search.trim().toLocaleLowerCase('ru');
      const rows = [...listings.values()].filter(r => r.school_id === school && r.status === 'active'
        && (category === 'Все' ? (!r.is_event || Boolean(favoriteUserId)) : category === 'Афиша' ? r.is_event : !r.is_event && r.category === category)
        && (!term || [r.title, r.description, r.category, r.price_text].some(value =>
          typeof value === 'string' && value.toLocaleLowerCase('ru').includes(term)))
        && (!favoriteUserId || favorites.has(key(favoriteUserId, r.id))));
      const result = pageRows(rows, before, 100, page);
      return { listings: result.rows.map(project), has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async listPendingListings(school) { return [...listings.values()].filter(r => r.school_id === school && r.status === 'pending').map(project); },
    async listPendingListingsPage(school, before = null) {
      if (!school) throw Error('invalid school scope');
      const cursor = before === null ? null : parseMessageCursor(before);
      if (before !== null && !cursor) throw Error('invalid listing cursor');
      const micros = row => BigInt(Date.parse(row.created_at)) * 1000n;
      const rows = [...listings.values()].filter(r => r.school_id === school && r.status === 'pending'
        && (!cursor || micros(r) > BigInt(cursor.micros)
          || (micros(r) === BigInt(cursor.micros) && r.id > cursor.id)))
        .sort((a,b) => Number(micros(a) - micros(b)) || a.id.localeCompare(b.id));
      const selected = rows.slice(0,100), last = selected.at(-1), hasMore = rows.length > 100;
      return { listings: selected.map(r => ({ ...project(r), photo_status: r.photo_status || 'none',
        photo_url: r.image_key ? '/api/v1/listings/' + r.id + '/photo' : null })),
        has_more: hasMore, next_cursor: hasMore ? formatMessageCursor(String(micros(last)), last.id) : null };
    },
    async getListingPhoto(id) { return listings.get(id) || null; },
    async moderateListingPhoto(id, school, reviewerId, decision) {
      const r = listings.get(id);
      if (!reviewer(reviewerId, school) || !r || r.school_id !== school || r.status !== 'pending'
        || !r.image_key || r.photo_status !== 'pending' || !['approved','rejected'].includes(decision)) return false;
      r.photo_status = decision; return true;
    },
    async moderateListing(id, school, reviewerId, decision) {
      const r = listings.get(id);
      if (!reviewer(reviewerId, school) || !r || r.school_id !== school || r.status !== 'pending'
        || !['active','rejected'].includes(decision) || (decision === 'active' && r.image_key && r.photo_status !== 'approved')) return false;
      r.status = decision; return true;
    },
    async listOwnActiveListingIds(user, school) {
      return [...listings.values()].filter(r => r.user_id === user && r.school_id === school && r.status === 'active').map(r => r.id);
    },
    async listOwnListingSummariesPage(user, school, before = null) {
      const result = pageRows([...listings.values()].filter(r => r.user_id === user && r.school_id === school), before, 100);
      return { listings: result.rows.map(r => ({ ...project(r), status: r.status, photo_status: r.photo_status })),
        has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async listMessagesPage(user, school, { page = 0, peerId = null, before = null, listingId = null } = {}) {
      const rows = [...messages.values()].filter(r => r.school_id === school && [r.sender_id,r.receiver_id].includes(user)
        && (!peerId || [r.sender_id,r.receiver_id].includes(peerId))
        && (listingId === null || (r.listing_id || '') === listingId));
      const result = pageRows(rows, before, 100, page);
      return { messages: result.rows, has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async countUnreadIncomingMessages(user, school) {
      return Math.min(10, [...messages.values()].filter(r => r.receiver_id === user && r.school_id === school && !r.is_read).length);
    },
    async listRecentIncomingNotificationMessages(user, school, before = null) {
      return pageRows([...messages.values()].filter(r => r.receiver_id === user && r.school_id === school), before, 51)
        .rows.map(r => ({ ...r, cursor_micros: String(BigInt(Date.parse(r.created_at)) * 1000n) }));
    },
    async listRecentSchoolNotificationListings(school, user, before = null) {
      return pageRows([...listings.values()].filter(r => r.school_id === school && r.user_id !== user && r.status === 'active'),
        before, 9).rows.map(r => ({ id: r.id, title: r.title, is_event: r.is_event, created_at: r.created_at,
          cursor_micros: String(BigInt(Date.parse(r.created_at)) * 1000n) }));
    },
    async listFavoriteIds(user, school) {
      return [...listings.values()].filter(r => r.school_id === school && r.status === 'active' && favorites.has(key(user, r.id))).map(r => r.id);
    },
    async lookupFavoriteIds(user, school, ids) {
      if (!user || !school || !Array.isArray(ids) || ids.length > 100) throw Error('invalid favorite scope');
      return [...new Set(ids)].filter(id => {
        const row = listings.get(id);
        return row?.school_id === school && row.status === 'active' && favorites.has(key(user, id));
      });
    },
    async setFavorite(user, id, value, school) {
      const r = listings.get(id);
      if (value && (!r || r.school_id !== school || r.status !== 'active')) return false;
      if (value) favorites.add(key(user, id)); else favorites.delete(key(user, id)); return true;
    },
    async getListingContactRecipient(id, sender, school) {
      const r = listings.get(id); return r && r.school_id === school && r.status === 'active' && r.user_id !== sender ? r.user_id : null;
    },
    async createPendingMessage(input) {
      const recipient = byId(input.receiver_id);
      if (!recipient || recipient.school_id !== input.school_id || input.receiver_id === input.sender_id)
        throw Object.assign(Error('recipient unavailable'), { code: 'recipient_unavailable' });
      if (input.listing_id) {
        const listing = listings.get(input.listing_id);
        if (!listing || listing.school_id !== input.school_id || listing.status !== 'active'
          || ![input.sender_id, input.receiver_id].includes(listing.user_id))
          throw Object.assign(Error('recipient unavailable'), { code: 'recipient_unavailable' });
      }
      if (pendingMessages.size >= 100 || !take(input.sender_id, 'message', 8, 60000))
        throw Object.assign(Error('quota exceeded'), { code: 'rate_limited' });
      const id = input.submission_id || randomUUID();
      if (pendingMessages.has(id) || messages.has(id)) return { code: 'submission_conflict' };
      pendingMessages.set(id, { ...input, id, created_at: new Date().toISOString() });
      return { id, status: 'pending' };
    },
    async listPendingMessages(school, before = null) {
      const cursor = before === null ? null : parseMessageCursor(before);
      if (!school || (before !== null && !cursor)) throw Error('invalid pending message cursor');
      const cutoff = Date.now() - 30 * 86400000;
      const micros = row => BigInt(Date.parse(row.created_at)) * 1000n;
      return [...pendingMessages.values()].filter(r => r.school_id === school && Date.parse(r.created_at) >= cutoff
        && (!cursor || micros(r) > BigInt(cursor.micros)
          || (micros(r) === BigInt(cursor.micros) && r.id > cursor.id)))
        .sort((a,b) => Number(micros(a) - micros(b)) || a.id.localeCompare(b.id)).slice(0,51)
        .map(({ id, sender_id, body, created_at }) => ({ id, sender_id, body, created_at,
          cursor_micros: String(BigInt(Date.parse(created_at)) * 1000n) }));
    },
    async listOwnPendingMessagesPage(user, school, before = null) {
      if (!user || !school) throw Error('invalid pending message owner');
      const cutoff = Date.now() - 30 * 86400000;
      const result = pageRows([...pendingMessages.values()].filter(r => r.sender_id === user && r.school_id === school
        && Date.parse(r.created_at) >= cutoff), before, 100);
      return { messages: result.rows.map(({ id, sender_id, receiver_id, listing_id, body, created_at }) =>
        ({ id, sender_id, receiver_id, listing_id, body, created_at })),
        has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async decidePendingMessage({ messageId, schoolId, reviewerId, decision }) {
      const r = pendingMessages.get(messageId);
      if (byId(reviewerId)?.role !== 'school_admin' || byId(reviewerId)?.school_id !== schoolId
        || !r || r.school_id !== schoolId || !['approve','reject'].includes(decision)) return false;
      if (decision === 'approve') messages.set(messageId, { ...r, is_read: false });
      else messageReviews.set(randomUUID(), { message_id: messageId, sender_id: r.sender_id,
        school_id: schoolId, created_at: new Date().toISOString() });
      audit(schoolId, reviewerId, r.sender_id, decision === 'approve' ? 'message_approved' : 'message_rejected');
      pendingMessages.delete(messageId); return true;
    },
    async listOwnMessageReviewResults(user, school, before = null) {
      if (!user || !school) throw Error('invalid review scope');
      const rows = [...messageReviews].filter(([, r]) => r.sender_id === user && r.school_id === school)
        .map(([id, r]) => ({ id, message_id: r.message_id, created_at: r.created_at }));
      const page = pageRows(rows, before, 100);
      return { results: page.rows.map(({ message_id, created_at }) => ({ message_id, created_at })),
        has_more: page.has_more, next_cursor: page.next_cursor };
    },
    async createMessage(input) {
      const recipient = byId(input.receiver_id);
      if (!recipient || recipient.school_id !== input.school_id || input.receiver_id === input.sender_id) return { code: 'recipient_unavailable' };
      const id = input.submission_id || randomUUID(), old = messages.get(id);
      if (old) return ['sender_id','receiver_id','school_id','listing_id','body'].every(k => old[k] === input[k])
        ? { id, status: 'approved' } : { code: 'submission_conflict' };
      if (messages.size >= 200 || !take(input.sender_id, 'message', 8, 60000)) return { code: 'rate_limited' };
      if (input.listing_id) {
        const listing = listings.get(input.listing_id);
        if (!listing || listing.school_id !== input.school_id || listing.status !== 'active'
          || ![input.sender_id, input.receiver_id].includes(listing.user_id)) return { code: 'recipient_unavailable' };
      }
      messages.set(id, { ...input, id, is_read: false, created_at: new Date().toISOString() }); return { id, status: 'approved' };
    },
    async listMessages(user, school) { return [...messages.values()].filter(r => r.school_id === school && [r.sender_id,r.receiver_id].includes(user)).reverse(); },
    async markMessageRead(user, school, id) { const r = messages.get(id); if (!r || r.receiver_id !== user || r.school_id !== school) return false; r.is_read = true; return true; },
    async markMessagesRead(user, school, ids) {
      if (!user || !school || !Array.isArray(ids) || ids.length > 100) throw Error('invalid message batch');
      let updated = 0;
      for (const id of new Set(ids)) {
        const row = messages.get(id);
        if (row?.receiver_id !== user || row.school_id !== school) continue;
        row.is_read = true; updated++;
      }
      return updated;
    },
    async getPublicEventOccupancy(id, school) {
      const event = listings.get(id);
      if (!event || event.school_id !== school || !event.is_event || event.status !== 'active') return null;
      return [...registrations.values()].filter(r => r.event_id === id && ['pending','confirmed'].includes(r.status)).length;
    },
    async registerForEvent(id, user, school) {
      const event = listings.get(id), actor = byId(user), k = key(user, id), prior = registrations.get(k);
      const fail = code => { throw Object.assign(Error(code), { code }); };
      if (!event || !event.is_event || event.status !== 'active' || event.school_id !== school || actor?.school_id !== school
        || !['open','request','limited'].includes(event.event_type)) return fail('event_unavailable');
      if (event.user_id === user) return fail('organizer_registration');
      if (prior && ['pending','confirmed'].includes(prior.status)) return fail('already_registered');
      const taken = [...registrations.values()].filter(r => r.event_id === id && ['pending','confirmed'].includes(r.status)).length;
      if (event.event_type === 'limited' && taken >= event.max_seats) return fail('no_seats_available');
      if (registrations.size >= 200 && !prior) return fail('event_unavailable');
      const status = event.event_type === 'request' ? 'pending' : 'confirmed';
      const row = { event_id: id, user_id: user, school_id: school, status, created_at: new Date().toISOString() };
      registrations.set(k, row); return { event_id: id, user_id: user, status };
    },
    async cancelEventRegistration(id, user, school) {
      const r = registrations.get(key(user, id));
      if (!r || r.school_id !== school || !['pending','confirmed'].includes(r.status)) return false;
      r.status = 'cancelled'; return true;
    },
    async listEventRegistrations(user, school, before = null) {
      const rows = [...registrations.values()].filter(r => r.user_id === user && r.school_id === school
        && (!before || r.event_id < before)).sort((a,b) => b.event_id.localeCompare(a.event_id));
      return { registrations: rows.slice(0,100).map(r => { const event = listings.get(r.event_id);
        return { event_id: r.event_id, user_id: user, status: r.status, created_at: r.created_at,
          event_title: event?.title, event_date: event?.event_date, event_time: event?.event_time, event_type: event?.event_type };
      }), has_more: rows.length > 100, next_cursor: rows.length > 100 ? rows[99].event_id : null };
    },
    async listEventApplicantsPage(id, school, viewer, before = null) {
      if (!id || !school || !viewer || (before !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(before)))
        throw Error('invalid event applicant page');
      const event = listings.get(id);
      if (!event || event.school_id !== school || !event.is_event || event.status !== 'active'
        || (event.user_id !== viewer && !reviewer(viewer, school)))
        return { applicants: [], has_more: false, next_cursor: null };
      const rows = [...registrations.values()].filter(r => r.event_id === id && r.school_id === school
        && byId(r.user_id)?.school_id === school && (before === null || r.user_id > before))
        .sort((a,b) => a.user_id.localeCompare(b.user_id));
      const applicants = rows.slice(0,100).map(r => {
        const p = byId(r.user_id);
        return { user_id: r.user_id, status: r.status, created_at: r.created_at, first_name: p?.first_name,
          last_name: p?.last_name, class_name: p?.class_name, person_type: p?.person_type, staff_position: p?.staff_position };
      });
      return { applicants, has_more: rows.length > 100, next_cursor: rows.length > 100 ? rows[99].user_id : null };
    },
    async listEventApplicants(id, school, viewer) {
      const event = listings.get(id);
      if (!event || event.school_id !== school || !event.is_event || event.status !== 'active'
        || (event.user_id !== viewer && !reviewer(viewer, school))) return [];
      return [...registrations.values()].filter(r => r.event_id === id && r.school_id === school).slice(0,100).map(r => {
        const p = byId(r.user_id);
        return { user_id: r.user_id, status: r.status, created_at: r.created_at, first_name: p?.first_name,
          last_name: p?.last_name, class_name: p?.class_name, person_type: 'student', staff_position: null };
      });
    },
    async moderateEventRegistration(id, user, viewer, school, decision) {
      const event = listings.get(id), r = registrations.get(key(user, id)), actor = byId(viewer);
      if (!event?.is_event || event.school_id !== school || actor?.school_id !== school
        || (event.user_id !== viewer && !reviewer(viewer, school)) || !r || r.school_id !== school
        || r.status !== 'pending' || !['confirmed','rejected'].includes(decision)) return false;
      r.status = decision; return true;
    },
    async listPendingEventReviews(school) {
      return [...registrations.values()].filter(r => r.school_id === school && r.status === 'pending')
        .slice(0,200).map(r => ({ event_id: r.event_id, event_title: listings.get(r.event_id)?.title,
          user_id: r.user_id, status: r.status, created_at: r.created_at, first_name: byId(r.user_id)?.first_name,
          last_name: byId(r.user_id)?.last_name, class_name: byId(r.user_id)?.class_name,
          person_type: 'student', staff_position: null }));
    },
    async listPendingEventReviewsPage(school, before = null) {
      const cursor = before === null ? null : parseEventReviewCursor(before);
      if (!school || (before !== null && !cursor)) throw Error('invalid event review cursor');
      const micros = row => BigInt(Date.parse(row.created_at)) * 1000n;
      const rows = [...registrations.values()].filter(r => r.school_id === school && r.status === 'pending'
        && listings.get(r.event_id)?.school_id === school && listings.get(r.event_id)?.status === 'active'
        && (!cursor || micros(r) > BigInt(cursor.micros)
          || (micros(r) === BigInt(cursor.micros) && (r.event_id > cursor.eventId
            || (r.event_id === cursor.eventId && r.user_id > cursor.userId)))))
        .sort((a,b) => Number(micros(a) - micros(b)) || a.event_id.localeCompare(b.event_id) || a.user_id.localeCompare(b.user_id));
      const selected = rows.slice(0,100), last = selected.at(-1), hasMore = rows.length > 100;
      return { applications: selected.map(r => {
        const p = byId(r.user_id);
        return { event_id: r.event_id, event_title: listings.get(r.event_id)?.title, user_id: r.user_id,
          status: r.status, created_at: r.created_at, first_name: p?.first_name, last_name: p?.last_name,
          class_name: p?.class_name, person_type: p?.person_type || 'student', staff_position: p?.staff_position || null };
      }), has_more: hasMore, next_cursor: hasMore ? formatEventReviewCursor(String(micros(last)), last.event_id, last.user_id) : null };
    },
    async listSchoolPulse(school, user) {
      const feed = [...announcements.values()].filter(r => r.school_id === school).reverse().slice(0, 6);
      const events = [...listings.values()].filter(r => r.school_id === school && r.status === 'active' && r.is_event && !r.max_seats)
        .map(r => ({ id: r.id, listing_id: r.id, title: r.title, body: r.description.slice(0,450), kind: 'open_event',
          published_at: r.created_at, event_starts_at: null, event_date: r.event_date, event_time: r.event_time }));
      const page = pollPage(school, user, null);
      return { announcements: [...events, ...feed].slice(0,6), polls: page.polls, polls_next_cursor: page.next_cursor };
    },
    async listSchoolPollPage(school, user, before) {
      if (!school || !user || !parseMessageCursor(before)) throw Error('invalid poll cursor');
      return pollPage(school, user, before);
    },
    async publishSchoolAnnouncement({ schoolId, authorId, title, body, kind, eventStartsAt }) {
      if (!reviewer(authorId, schoolId)) return { ok: false, code: 'trusted_school_role_required' };
      if ([...announcements.values()].filter(r => r.school_id === schoolId && Date.parse(r.published_at) >= Date.now() - 86400000).length >= 4)
        return { ok: false, code: 'daily_announcement_limit' };
      const id = randomUUID();
      announcements.set(id, { id, school_id: schoolId, author_id: authorId, title, body, kind, event_starts_at: eventStartsAt, published_at: new Date().toISOString() });
      return { ok: true, id };
    },
    async publishSchoolPoll({ schoolId, authorId, question, options, closesAt }) {
      if (!reviewer(authorId, schoolId)) return { ok: false, code: 'trusted_school_role_required' };
      if ([...polls.values()].filter(r => r.school_id === schoolId && Date.parse(r.created_at) >= Date.now() - 86400000).length >= 2)
        return { ok: false, code: 'daily_poll_limit' };
      const id = randomUUID(); polls.set(id, { id, school_id: schoolId, author_id: authorId, question, options, closes_at: closesAt,
        created_at: new Date().toISOString(), votes: new Map() });
      return { ok: true, id };
    },
    async voteSchoolPoll({ pollId, schoolId, userId, choiceIndex }) {
      const poll = polls.get(pollId);
      if (byId(userId)?.school_id !== schoolId || !poll || poll.school_id !== schoolId) return { ok: false, code: 'poll_unavailable' };
      if (Date.parse(poll.closes_at) <= Date.now()) return { ok: false, code: 'poll_closed' };
      if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex >= poll.options.length) return { ok: false, code: 'invalid_choice' };
      if (poll.votes.has(userId)) return { ok: false, code: 'already_voted' };
      poll.votes.set(userId, choiceIndex); return { ok: true };
    },
    async createIdea(input) {
      if (ideas.size >= 100 || !take(input.user_id, 'idea', 5, 3600000)) return { code: 'rate_limited' };
      const id = input.submission_id || randomUUID();
      if (ideas.has(id)) return { code: 'submission_conflict' };
      if ((input.image_keys || []).some(k => uploads.get(k)?.user !== input.user_id || uploads.get(k)?.status !== 'pending')) throw Error('invalid image');
      for (const k of input.image_keys || []) uploads.get(k).status = 'linked';
      ideas.set(id, { ...input, id, created_at: new Date().toISOString() }); return { id };
    },
    async listOwnIdeasPage(user, school, before = null) {
      const result = pageRows([...ideas.values()].filter(r => r.user_id === user && r.school_id === school), before, 50);
      return { ideas: result.rows.map(r => ({ id: r.id, text: r.text, image_status: r.image_status,
        ai_status: r.ai_status, admin_status: r.admin_status, created_at: r.created_at, image_count: r.image_keys.length })),
        has_more: result.has_more, next_cursor: result.next_cursor };
    },
    async listPendingSchoolIdeas(school, reviewerId, role, before = null) {
      if (!reviewer(reviewerId, school) || byId(reviewerId)?.role !== role) throw Error('forbidden');
      return pageRows([...ideas.values()].filter(r => r.school_id === school && r.user_id !== reviewerId
        && r.admin_status === 'new' && r.ai_status !== 'rejected' && (role === 'school_admin' || r.ai_status === 'approved')),
        before, 51).rows.map(r => ({ id: r.id, text: r.text, image_status: r.image_status, ai_status: r.ai_status,
          image_keys: r.image_keys, created_at: r.created_at, cursor_micros: String(BigInt(Date.parse(r.created_at)) * 1000n) }));
    },
    async getSchoolIdeaImage(id, index) {
      const r = ideas.get(id), image = r?.image_keys[index];
      return r && image && ['pending','approved'].includes(r.image_status)
        ? { user_id: r.user_id, school_id: r.school_id, image_key: image, image_status: r.image_status, ai_status: r.ai_status } : null;
    },
    async reviewSchoolIdeaText({ ideaId, schoolId, reviewerId, decision }) {
      const r = ideas.get(ideaId), actor = byId(reviewerId);
      if (actor?.role !== 'school_admin' || actor.school_id !== schoolId || !r || r.school_id !== schoolId
        || r.user_id === reviewerId || r.ai_status !== 'pending' || !['approve','reject'].includes(decision)) return false;
      r.ai_status = decision === 'approve' ? 'approved' : 'rejected';
      if (decision === 'reject') {
        for (const k of r.image_keys) { const upload = uploads.get(k); if (upload?.user === r.user_id) upload.status = 'pending'; }
        r.image_keys = []; r.image_status = 'rejected';
      }
      return true;
    },
    async reviewSchoolIdeaImages({ ideaId, schoolId, reviewerId, decision }) {
      const r = ideas.get(ideaId), actor = byId(reviewerId);
      if (!reviewer(reviewerId, schoolId) || !r || r.school_id !== schoolId || r.user_id === reviewerId
        || r.image_status !== 'pending' || !r.image_keys.length || !['approve','reject'].includes(decision)
        || (actor.role === 'council_member' && r.ai_status !== 'approved')) return false;
      r.image_status = decision === 'approve' ? 'approved' : 'rejected';
      if (decision === 'reject') {
        for (const k of r.image_keys) { const upload = uploads.get(k); if (upload?.user === r.user_id) upload.status = 'pending'; }
        r.image_keys = [];
      }
      return true;
    },
    async listSchoolIdeaWorkflow(school, reviewerId, before = null, status = null) {
      if (!reviewer(reviewerId, school)) throw Error('forbidden');
      return pageRows([...ideas.values()].filter(r => r.school_id === school && r.ai_status === 'approved'
        && (status === null || r.admin_status === status)), before, 51).rows.map(r => ({
          id: r.id, text: r.text, admin_status: r.admin_status, created_at: r.created_at, is_own: r.user_id === reviewerId,
          cursor_micros: String(BigInt(Date.parse(r.created_at)) * 1000n) }));
    },
    async updateSchoolIdeaWorkflow({ ideaId, schoolId, reviewerId, status }) {
      const r = ideas.get(ideaId);
      if (!reviewer(reviewerId, schoolId) || !r || r.school_id !== schoolId || r.ai_status !== 'approved') return false;
      const allowed = r.admin_status === 'new' ? ['in_progress','rejected'] : r.admin_status === 'in_progress' ? ['done','rejected'] : [];
      if (!allowed.includes(status)) return false;
      r.admin_status = status; return true;
    },
    async listNotificationReadStates(user) { return [...(readStates.get(user) || [])].map(notification_key => ({ notification_key })); },
    async lookupNotificationReadStates(user, keys) { return keys.filter(k => readStates.get(user)?.has(k)).map(notification_key => ({ notification_key })); },
    async saveNotificationReadStates(user, keys) {
      const saved = readStates.get(user) || new Set();
      if (saved.size + keys.filter(k => !saved.has(k)).length > 10000) throw Error('notification capacity reached');
      keys.forEach(k => saved.add(k)); readStates.set(user, saved); return true;
    },
    async getActiveSchoolListing(school, id) {
      const r = listings.get(id); return r && r.school_id === school && r.status === 'active' ? project(r) : null;
    },
    async listOwnIdeas(user, school) { return [...ideas.values()].filter(r => r.user_id === user && r.school_id === school); },
  };
  Object.assign(repo, {
    async getSchoolAgentMetrics(school) {
      if (school !== 'synthetic-school') throw Error('unknown synthetic school');
      const rows = [...listings.values()].filter(r => r.school_id === school);
      return {
        listings: { active: rows.filter(r => r.status === 'active').length,
          new_24h: rows.filter(r => Date.now() - Date.parse(r.created_at) < 86400000).length },
        safety: { unreviewed: 0, high_unreviewed: 0 },
        account_requests: { deletion_pending: 0, active_suspensions: 0 },
        ideas: { awaiting_council: [...ideas.values()].filter(r => r.school_id === school && r.admin_status === 'new').length },
      };
    },
    async countPendingSchoolAgentIdeas(school) {
      return [...schoolAgentIdeas.values()].filter(r => r.school_id === school && r.status === 'pending').length;
    },
    async saveSchoolAgentReport(report) {
      schoolReports.set(report.schoolId, { report_date: report.date, summary: report.summary, metrics: report.metrics });
    },
    async createSchoolAgentIdea({ id, schoolId, date, rule, count }) {
      if (schoolAgentIdeas.has(id)) return false;
      schoolAgentIdeas.set(id, { id, school_id: schoolId, report_date: date, title: rule.title,
        summary: rule.summary(count), proposed_by: rule.proposedBy, status: 'pending' });
      return true;
    },
    async getSchoolAgentDashboard(school) {
      return { report: schoolReports.get(school) || null,
        ideas: [...schoolAgentIdeas.values()].filter(r => r.school_id === school && r.status === 'pending').slice(0, 20) };
    },
    async reviewSchoolAgentIdea({ id, schoolId, reviewerId, decision }) {
      const actor = byId(reviewerId), row = schoolAgentIdeas.get(id);
      if (!actor?.active || actor.role !== 'school_admin' || actor.school_id !== schoolId
          || !row || row.school_id !== schoolId || row.status !== 'pending'
          || !['approved', 'rejected'].includes(decision)) return false;
      row.status = decision;
      return true;
    },
  });
  return repo;
}
