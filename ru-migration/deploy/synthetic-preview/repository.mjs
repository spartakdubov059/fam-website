// Disposable synthetic preview only. Never used by the production runtime.
import { randomUUID } from 'node:crypto';

export function createPreviewRepository() {
  const listings = new Map(), uploads = new Map(), favorites = new Set(), messages = new Map(), pendingMessages = new Map(), ideas = new Map();
  const profiles = new Map([
    ['student', { id: '11111111-1111-4111-8111-111111111111', role: 'student', first_name: 'Тест', last_name: 'Ученик' }],
    ['second', { id: '22222222-2222-4222-8222-222222222222', role: 'student', first_name: 'Второй', last_name: 'Ученик' }],
    ['admin', { id: '33333333-3333-4333-8333-333333333333', role: 'school_admin', first_name: 'Тест', last_name: 'Администратор' }],
    ['council', { id: '44444444-4444-4444-8444-444444444444', role: 'council_member', first_name: 'Тест', last_name: 'Совет' }],
  ].map(([key, p]) => [key, { ...p, school_id: 'synthetic-school', class_name: '8А', active: true }]));
  const byId = id => [...profiles.values()].find(p => p.id === id);
  const reviewer = (id, school) => ['school_admin','council_member'].includes(byId(id)?.role) && byId(id)?.school_id === school;
  const project = row => ({ id: row.id, title: row.title, description: row.description, category: row.category,
    price_text: row.price_text, is_event: row.is_event, event_date: row.event_date, event_time: row.event_time,
    event_type: row.event_type, max_seats: row.max_seats, created_at: row.created_at,
    photo_url: row.image_key && row.photo_status === 'approved' ? '/api/v1/listings/' + row.id + '/photo' : null });
  const key = (user, listing) => user + ':' + listing;
  const quota = new Map();
  function take(user, action, limit, ms) {
    const k = key(user, action), now = Date.now(), q = (quota.get(k) || []).filter(t => now - t < ms);
    if (q.length >= limit) return false;
    q.push(now); quota.set(k, q); return true;
  }
  const repo = {
    profiles,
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
    async createListing(input) {
      const id = input.submission_id || randomUUID(), old = listings.get(id);
      if (old) return old.user_id === input.user_id && Object.keys(input).every(k => old[k] === input[k])
        ? { id } : { code: 'submission_conflict' };
      if (listings.size >= 100 || !take(input.user_id, 'listing', 5, 3600000)) return { code: 'rate_limited' };
      if (input.image_key) {
        const upload = uploads.get(input.image_key);
        if (!upload || upload.user !== input.user_id || upload.status !== 'pending') throw Error('invalid image');
        upload.status = 'linked';
      }
      listings.set(id, { ...input, id, created_at: new Date().toISOString() }); return { id };
    },
    async listActiveListings(school) { return [...listings.values()].filter(r => r.school_id === school && r.status === 'active').reverse().map(project); },
    async listActiveListingsPage(school, { page = 0, search = '', category = 'Все', favoriteUserId = null, before = null } = {}) {
      if (before) throw Error('cursor unsupported');
      const rows = [...listings.values()].filter(r => r.school_id === school && r.status === 'active'
        && (category === 'Все' || (category === 'Афиша' ? r.is_event : r.category === category))
        && (!search || (r.title + ' ' + r.description).toLowerCase().includes(search.toLowerCase()))
        && (!favoriteUserId || favorites.has(key(favoriteUserId, r.id)))).reverse();
      return { listings: rows.slice(page * 100, page * 100 + 100).map(project), has_more: rows.length > (page + 1) * 100, next_cursor: null };
    },
    async listPendingListings(school) { return [...listings.values()].filter(r => r.school_id === school && r.status === 'pending').map(project); },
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
    async listFavoriteIds(user, school) {
      return [...listings.values()].filter(r => r.school_id === school && r.status === 'active' && favorites.has(key(user, r.id))).map(r => r.id);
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
      if (before) throw Error('cursor unsupported');
      return [...pendingMessages.values()].filter(r => r.school_id === school).slice(0, 50);
    },
    async listOwnPendingMessagesPage(user, school, before = null) {
      if (before) throw Error('cursor unsupported');
      return { messages: [...pendingMessages.values()].filter(r => r.sender_id === user && r.school_id === school), has_more: false, next_cursor: null };
    },
    async decidePendingMessage({ messageId, schoolId, reviewerId, decision }) {
      const r = pendingMessages.get(messageId);
      if (byId(reviewerId)?.role !== 'school_admin' || byId(reviewerId)?.school_id !== schoolId
        || !r || r.school_id !== schoolId || !['approve','reject'].includes(decision)) return false;
      if (decision === 'approve') messages.set(messageId, { ...r, is_read: false });
      pendingMessages.delete(messageId); return true;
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
    async createIdea(input) {
      if (ideas.size >= 100 || !take(input.user_id, 'idea', 5, 3600000)) return { code: 'rate_limited' };
      const id = input.submission_id || randomUUID();
      if (ideas.has(id)) return { code: 'submission_conflict' };
      if ((input.image_keys || []).some(k => uploads.get(k)?.user !== input.user_id || uploads.get(k)?.status !== 'pending')) throw Error('invalid image');
      for (const k of input.image_keys || []) uploads.get(k).status = 'linked';
      ideas.set(id, { ...input, id }); return { id };
    },
    async listOwnIdeas(user, school) { return [...ideas.values()].filter(r => r.user_id === user && r.school_id === school); },
  };
  return repo;
}
