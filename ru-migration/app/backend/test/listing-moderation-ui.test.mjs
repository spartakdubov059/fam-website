import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeListingModeration } from '../../web/listing-moderation.js';

class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.dataset = {}; this.value = ''; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  insertBefore(item, before) { if (before === null) this.append(item); else this.children.splice(this.children.indexOf(before), 0, item); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  setAttribute(name, value) { this[name] = value; }
}

function fixture() {
  const panel = new FakeNode('section');
  panel.hidden = true;
  const status = new FakeNode('p');
  const queue = new FakeNode('div');
  const safetyBadge = new FakeNode('span'); safetyBadge.hidden = true;
  const deletionFormSection = new FakeNode('section'); deletionFormSection.hidden = true;
  const deletionForm = new FakeNode('form');
  const deletionTarget = new FakeNode('select');
  const deletionReasonCode = new FakeNode('select'); deletionReasonCode.value = 'spam';
  const deletionReason = new FakeNode('textarea');
  const deletionStatus = new FakeNode('p');
  const ownDeletionRequests = new FakeNode('div');
  const deletionReviewSection = new FakeNode('section'); deletionReviewSection.hidden = true;
  const deletionReviewStatus = new FakeNode('p');
  const deletionReviewQueue = new FakeNode('div');
  const elements = { ruModeration: panel, ruModerationStatus: status, ruModerationQueue: queue, ruSafetyBadge: safetyBadge,
    ruDeletionRequestSubmit: deletionFormSection, ruDeletionRequestForm: deletionForm, ruDeletionTarget: deletionTarget,
    ruDeletionReasonCode: deletionReasonCode, ruDeletionReason: deletionReason, ruDeletionRequestStatus: deletionStatus,
    ruDeletionOwnRequests: ownDeletionRequests, ruDeletionRequestReview: deletionReviewSection,
    ruDeletionReviewStatus: deletionReviewStatus, ruDeletionReviewQueue: deletionReviewQueue };
  return { document: { getElementById: id => elements[id], createElement: tag => new FakeNode(tag) }, panel, status, queue };
}

test('a failed event queue does not hide listings and the incomplete result is explicit', async () => {
  const f = fixture();
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'council_member' } }) };
    if (url === '/api/v1/event-registrations/review') throw Error('offline');
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Тестовое объявление', description: 'Описание' },
    ] }) };
    return { ok: false, status: 503, json: async () => null };
  } });
  assert.ok(f.queue.children.some(card => card.children.some(child => child.textContent === 'Тестовое объявление')));
  assert.match(f.status.textContent, /Часть очередей недоступна/);
});

test('an authorization failure clears the moderation queue even if another queue succeeds', async () => {
  const f = fixture();
  f.queue.append(new FakeNode('article'));
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'council_member' } }) };
    if (url === '/api/v1/event-registrations/review') return { ok: false, status: 403, json: async () => null };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Закрыто', description: 'Описание' },
    ] }) };
    return { ok: false, status: 503, json: async () => null };
  } });
  assert.deepEqual(f.queue.children, []);
  assert.match(f.status.textContent, /Проверьте сеанс/);
});

test('school listing removal is available to administrators and requires confirmation and step-up', async () => {
  const f = fixture(), calls = [];
  const listingId = '22222222-2222-4222-8222-222222222222';
  let removed = false;
  const reply = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
  await initializeListingModeration({ ...f, confirmImpl: () => true,
    promptImpl: message => message.includes('шестизначный') ? '123456' : 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ',
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/v1/me') return reply({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111', role: 'school_admin' } });
      if (url === '/api/v1/school/admin/overview') return reply({ ok: true, users: [], audit: [], deletion_requests: [], suspensions: [],
        listings: removed ? [] : [{ id: listingId, title: '<Объявление>', status: 'active' }] });
      if (url === `/api/v1/school/listings/${listingId}`) {
        assert.equal(init.method, 'DELETE');
        if (!calls.some(call => call.url === '/api/v1/me/step-up/email' && JSON.parse(call.init.body).action === 'verify'))
          return reply({ error: 'fresh_authentication_required' }, 403);
        removed = true; return reply({ ok: true, image_cleanup: 'queued' });
      }
      if (url === '/api/v1/me/step-up/email') return reply({ ok: true });
      return reply({ ok: true, listings: [], applications: [], requests: [], targets: [], suspensions: [], reports: [], messages: [], ideas: [] });
    } });
  const overview = f.queue.children.find(item => item.children[0]?.textContent === 'Обзор школы');
  const panel = overview.children.find(item => item.children[0]?.textContent === 'Объявления школы');
  const button = panel.children.find(item => item.tagName === 'article').children.find(item => item.tagName === 'button');
  await button.listeners.click();
  assert.equal(removed, true);
  assert.equal(calls.filter(call => call.url === `/api/v1/school/listings/${listingId}`).length, 2);
  assert.match(f.status.textContent, /Очистка фотографии ожидает/);
});

test('school moderators review same-school pending photos and publish only after photo approval', async () => {
  const f = fixture();
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const calls = [];
  await initializeListingModeration({ ...f, promptImpl: () => '123456', fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'council_member' } }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/listings/moderation' && calls.filter(call => call.url === url).length === 1) {
      return { ok: true, json: async () => ({ ok: true, listings: [{ id, title: '<script>unsafe</script>', description: 'Текст', category: 'Учёба', photo_status: 'pending', photo_url: `/api/v1/listings/${id}/photo` }] }) };
    }
    if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url === '/api/v1/school/ideas/workflow') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url === `/api/v1/listings/${id}/photo`) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({ ok: true, listings: [] }) };
  } });
  assert.equal(f.panel.hidden, false);
  const card = f.queue.children[0];
  assert.equal(card.children[0].textContent, '<script>unsafe</script>');
  assert.equal(card.children[3].tagName, 'img');
  const actions = card.children.at(-1).children;
  assert.deepEqual(actions.map(button => button.textContent), ['Одобрить фото', 'Отклонить фото', 'Отклонить объявление']);
  await actions[0].listeners.click();
  const decision = calls.find(call => call.url === `/api/v1/listings/${id}/photo`);
  assert.equal(decision.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(decision.init.body), { decision: 'approve' });
  assert.equal(f.status.textContent, 'Очереди школьной проверки пусты.');
});

test('school moderation UI moves approved ideas through work and completion statuses', async () => {
  const f = fixture(); const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const calls = [];
  let adminStatus = 'new';
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'council_member' } }) };
    if (url === '/api/v1/school/ideas/workflow') return { ok: true, json: async () => ({ ok: true, ideas: [{ id, text: 'Предложение школы', admin_status: adminStatus, is_own: false }] }) };
    if (url === `/api/v1/school/ideas/workflow/${id}/status` && init.method === 'PATCH') {
      adminStatus = JSON.parse(init.body).status; return { ok: true, json: async () => ({ ok: true, admin_status: adminStatus }) };
    }
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url.endsWith('/review')) return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    return { ok: true, json: async () => ({ ok: true, requests: [], targets: [], suspensions: [], reports: [], alerts: [], messages: [], users: [], audit: [], deletion_requests: [] }) };
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Работа с одобренными идеями');
  assert.ok(panel, `workflow panel missing: ${f.status.textContent}; panels=${f.queue.children.map(item => item.children[0]?.textContent).join('|')}`);
  const all = panel.children.find(item => item.className === 'ru-idea-workflow-all');
  assert.deepEqual(all.children[0].children.at(-1).children.map(button => button.textContent), ['Взять в работу', 'Отклонить']);
  await all.children[0].children.at(-1).children[0].listeners.click();
  const update = calls.find(call => call.url.endsWith('/status'));
  assert.deepEqual(JSON.parse(update.init.body), { status: 'in_progress' });
  const updatedPanel = f.queue.children.find(item => item.children[0]?.textContent === 'Работа с одобренными идеями');
  const updatedAll = updatedPanel.children.find(item => item.className === 'ru-idea-workflow-all');
  assert.deepEqual(updatedAll.children[0].children.at(-1).children.map(button => button.textContent), ['Отклонить', 'Отметить выполненной']);
});

test('school admin bulk idea cleanup uses source-authorized role and exact confirmation without auth_time', async () => {
  const f = fixture(); const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const calls = [];
  const prompt = 'УДАЛИТЬ ИДЕЮ ШКОЛЫ';
  let present = true;
  await initializeListingModeration({ ...f, confirmImpl: () => true, promptImpl: () => prompt,
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
      if (url === '/api/v1/school/ideas/workflow') return { ok: true, json: async () => ({ ok: true, has_more: false, ideas: present
        ? [{ id, text: 'Идея участника', admin_status: 'in_progress', is_own: false }] : [] }) };
      if (url === `/api/v1/ideas/${id}` && init.method === 'DELETE') {
        present = false;
        return { ok: true, json: async () => ({ ok: true, deleted: true, image_cleanup: 'complete' }) };
      }
      return { ok: true, json: async () => ({ ok: true, listings: [], applications: [], ideas: [], requests: [], targets: [], suspensions: [], reports: [], alerts: [], messages: [], users: [], audit: [], deletion_requests: [] }) };
    } });
  const panel = f.queue.children.find(item => item.children?.[0]?.textContent === 'Работа с одобренными идеями');
  assert.ok(panel);
  await panel.children.find(item => item.className === 'ru-idea-workflow-all').children[0].listeners.click();
  const deletion = calls.find(call => call.url === `/api/v1/ideas/${id}` && call.init.method === 'DELETE');
  assert.ok(deletion, 'Yandex cookie session can use the source-authorized same-school administrator action');
  assert.deepEqual(JSON.parse(deletion.init.body), { confirmation: prompt, expected_status: 'in_progress' });
  assert.equal(f.status.textContent, 'Удалены идеи в работе: 1.');
});

test('school moderators can inspect and decide idea photos without rendering user text as HTML', async () => {
  const f = fixture(); const calls = [];
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const key = 'pending/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp';
  let imageStatus = 'pending';
  let ideasPayload;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/school/ideas') {
      ideasPayload = { ok: true, ideas: imageStatus === 'pending'
        ? [{ id, text: '<img src=x onerror=alert(1)>', image_keys: [key], image_status: imageStatus, ai_status: 'pending' }] : [] };
      return { ok: true, json: async () => ideasPayload };
    }
    if (url === `/api/v1/school/ideas/${id}/images` && init.method === 'PATCH') { imageStatus = 'approved'; return { ok: true, json: async () => ({ ok: true, image_status }) }; }
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url.endsWith('/review')) return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions' || url === '/api/v1/suspensions/targets' || url === '/api/v1/role-management/targets') return { ok: true, json: async () => ({ ok: true, suspensions: [], targets: [] }) };
    if (url === '/api/v1/school/admin/safety-reports') return { ok: true, json: async () => ({ ok: true, reports: [] }) };
    if (url === '/api/v1/messages/moderation') return { ok: true, json: async () => ({ ok: true, messages: [] }) };
    if (url === '/api/v1/school/admin/technical-alerts') return { ok: true, json: async () => ({ ok: true, alerts: [] }) };
    if (url === '/api/v1/school/admin/overview') return { ok: true, json: async () => ({ ok: true, users: [], listings: [], audit: [], deletion_requests: [], suspensions: [] }) };
    if (url === '/api/v1/school/admin/agent-dashboard') return { ok: true, json: async () => ({ ok: true, report: null, ideas: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const panel = f.queue.children.find(item => item.children?.[0]?.textContent === 'Школьные идеи и фотографии');
  const card = panel?.children.find(item => item.tagName === 'article');
  assert.ok(card);
  assert.equal(card.children[0].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(card.children[1].textContent, 'Текст ожидает решения школы.');
  assert.deepEqual(card.children[2].children.map(button => button.textContent), ['Одобрить текст', 'Отклонить текст']);
  assert.equal(card.children[3].tagName, 'img');
  assert.equal(card.children[3].src, `/api/v1/ideas/${id}/images/0`);
  assert.equal(card.children[3].alt, 'Фото к школьной идее 1');
  const actions = card.children[4].children;
  assert.deepEqual(actions.map(button => button.textContent), ['Одобрить фото', 'Отклонить фото']);
  await actions[0].listeners.click();
  const decision = calls.find(call => call.url === `/api/v1/school/ideas/${id}/images` && call.init.method === 'PATCH');
  assert.deepEqual(JSON.parse(decision.init.body), { decision: 'approve' });
  assert.equal(imageStatus, 'approved');
});

test('pending school idea text can be approved with a separate same-origin moderation decision', async () => {
  const f = fixture(); const calls = [];
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [
      { id, text: 'Синтетическая идея', image_keys: [], image_status: 'none', ai_status: 'pending' },
    ] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url.endsWith('/review')) return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const panel = f.queue.children.find(item => item.children?.[0]?.textContent === 'Школьные идеи и фотографии');
  const card = panel.children.find(item => item.tagName === 'article');
  await card.children[2].children[0].listeners.click();
  const call = calls.find(item => item.url === `/api/v1/school/ideas/${id}/moderation`);
  assert.equal(call.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(call.init.body), { decision: 'approve' });
});

test('student profiles do not receive the school moderation queue', async () => {
  const f = fixture();
  const routes = [];
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    routes.push(url);
    return { ok: true, json: async () => ({ ok: true, profile: { role: 'student' } }) };
  } });
  assert.deepEqual(routes, ['/api/v1/me']);
  assert.equal(f.panel.hidden, true);
});

test('school admins see active suspensions returned by the same-school endpoint as text', async () => {
  const f = fixture(); const calls = [];
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [{ target_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', target_role: 'student', reason: '<script>unsafe</script>', expires_at: '2099-01-01T00:00:00Z' }] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/staff-verifications') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.ok(calls.some(call => call.url === '/api/v1/suspensions' && call.init.credentials === 'same-origin'));
  const card = f.queue.children.find(item => item.children?.[1]?.textContent?.startsWith('ID аккаунта:'));
  assert.equal(card.children[1].textContent, 'ID аккаунта: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(card.children[2].textContent, 'Причина: <script>unsafe</script>');
  assert.equal(card.children[2].tagName, 'p');
});

test('school admins can review rule-based analyst suggestions with safe text rendering', async () => {
  const f = fixture(); const calls = []; let pending = true;
  const ideaId = 'a'.repeat(64);
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'admin-a', role: 'school_admin' } }) };
    if (url === '/api/v1/school/admin/agent-dashboard') return { ok: true, json: async () => ({ ok: true,
      report: { summary: '<script>summary</script>', generated_at: '2026-11-14T06:00:00Z' },
      ideas: pending ? [{ id: ideaId, title: '<script>idea</script>', summary: 'Синтетическое предложение', evidence_summary: 'Только агрегированные показатели.' }] : [] }) };
    if (url === `/api/v1/school/admin/agent-ideas/${ideaId}`) { pending = false; return { ok: true, json: async () => ({ ok: true }) }; }
    return { ok: true, json: async () => ({ ok: true, listings: [], applications: [], requests: [], suspensions: [], targets: [], reports: [], messages: [] }) };
  } });
  const card = f.queue.children.find(item => item.children?.[0]?.textContent === 'Ежедневная сводка и предложения помощников');
  assert.ok(card, 'school analyst dashboard should be rendered in the moderation queue');
  assert.equal(card.children[0].textContent, 'Ежедневная сводка и предложения помощников');
  assert.equal(card.children[1].textContent, '<script>summary</script>');
  const idea = card.children.find(item => item.tagName === 'article');
  assert.equal(idea.children[0].textContent, '<script>idea</script>');
  const actions = idea.children.at(-1).children;
  assert.deepEqual(actions.map(item => item.textContent), ['Принять к работе', 'Отклонить']);
  await actions[0].listeners.click();
  const review = calls.find(call => call.url === `/api/v1/school/admin/agent-ideas/${ideaId}`);
  assert.equal(review.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(review.init.body), { decision: 'approve' });
  assert.equal(pending, false);
  assert.equal(f.status.textContent, 'Предложение помощника принято к работе.');
});

test('school admins do not request or see global technical alerts', async () => {
  const f = fixture(); const calls = [];
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'admin-a', role: 'school_admin' } }) };
    if (url === '/api/v1/school/admin/technical-alerts') return { ok: true, json: async () => ({ ok: true, digest: {
      digest_slot: '2026-11-15T12:00', generated_at: '2026-11-15T12:01:00Z',
      summary: '<script>unsafe</script>', metrics: { total_events_24h: 3, events_last_hour: 1, events: [] },
    }, alerts: [
      { event_code: 'database_request_failed', page_area: 'database', event_count: 3, severity: 'critical', hour_bucket: '2026-11-15T12:00:00Z' },
      { event_code: 'unhandled_rejection', page_area: 'other', event_count: 10, severity: 'warning', hour_bucket: '2026-11-15T12:00:00Z' },
      { event_code: '<script>x</script>', page_area: 'other', event_count: 999, severity: 'critical', hour_bucket: '2026-11-15T12:00:00Z' },
    ] }) };
    if (url === '/api/v1/school/admin/overview') return { ok: true, json: async () => ({ ok: true,
      users: [{ id: '11111111-1111-4111-8111-111111111111', role: 'student' }],
      listings: [{ id: '22222222-2222-4222-8222-222222222222', status: 'active' }, { id: '33333333-3333-4333-8333-333333333333', status: 'pending' }],
      deletion_requests: [], suspensions: [], audit: [
        { action: 'role_granted', assigned_role: 'council_member', request_id: '11111111-1111-4111-8111-111111111111', created_at: '2026-11-15T11:00:00Z' },
        { action: 'listing_deleted', created_at: '2026-11-15T12:00:00Z', actor: '<unsafe>' }] }) };
    if (url === '/api/v1/school/admin/safety-reports') return { ok: true, json: async () => ({ ok: true, reports: [] }) };
    if (url === '/api/v1/messages/moderation') return { ok: true, json: async () => ({ ok: true, messages: [] }) };
    if (url === '/api/v1/school/admin/agent-dashboard') return { ok: true, json: async () => ({ ok: true, report: null, ideas: [] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url.endsWith('/review')) return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/suspensions/targets' || url === '/api/v1/role-management/targets') return { ok: true, json: async () => ({ ok: true, targets: [] }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(calls.some(call => call.url === '/api/v1/school/admin/technical-alerts'), false);
  assert.equal(f.queue.children.some(item => item.children?.[0]?.textContent === 'Технические предупреждения FAM за сутки'), false);
  const overview = f.queue.children.find(item => item.children?.[0]?.textContent === 'Обзор школы');
  assert.ok(overview);
  assert.equal(overview.children[1].textContent, 'В выборке: активных профилей — 1, активных публикаций — 1, ожидают проверки — 1, заявок на удаление — 0, ограничений — 0.');
  assert.match(overview.children[2].textContent, /последними 100 профилями и публикациями/);
  assert.ok(overview.children.some(child => child.textContent.includes('Назначена школьная роль · Участник совета · Заявка 11111111-1111-4111-8111-111111111111')));
  assert.equal(overview.children.at(-1).textContent,
    `Удалено объявление · ${new Date('2026-11-15T12:00:00Z').toLocaleString('ru-RU')}`);
  assert.equal(overview.textContent.includes('<unsafe>'), false);
});

test('school account deletion fails safely when email step-up is unavailable', async () => {
  const f = fixture(); const calls = []; const confirmations = []; const prompts = [];
  const adminId = '11111111-1111-4111-8111-111111111111';
  const studentId = '22222222-2222-4222-8222-222222222222';
  const councilId = '33333333-3333-4333-8333-333333333333';
  const otherAdminId = '44444444-4444-4444-8444-444444444444';
  const removed = new Set();
  let deletionRequests = 0;
  const accounts = [
    { id: adminId, role: 'school_admin', first_name: 'Главный', last_name: 'Администратор' },
    { id: studentId, role: 'student', first_name: 'Иван', last_name: 'Ученик', class_name: '7А' },
    { id: councilId, role: 'council_member', first_name: 'Мария', last_name: 'Совет' },
    { id: otherAdminId, role: 'school_admin', first_name: 'Другой', last_name: 'Администратор' },
  ];
  const confirmation = 'УДАЛИТЬ АККАУНТ УЧАСТНИКА';
  await initializeListingModeration({ ...f,
    confirmImpl: message => { confirmations.push(message); return true; },
    promptImpl: message => { prompts.push(message); return confirmation; },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: adminId, role: 'school_admin' } }) };
      if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
      if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
      if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
      if (url === '/api/v1/school/admin/overview') return { ok: true, json: async () => ({ ok: true,
        users: accounts.filter(account => !removed.has(account.id)), listings: [], audit: [], deletion_requests: [], suspensions: [] }) };
      if (url === '/api/v1/school/admin/agent-dashboard') return { ok: true, json: async () => ({ ok: true, report: null, ideas: [] }) };
      if (url === `/api/v1/school/accounts/${studentId}` && init.method === 'DELETE') {
        deletionRequests++;
        return { ok: false, status: 403, json: async () => ({ ok: false, error: 'fresh_authentication_required' }) };
      }
    if (url === '/api/v1/me/step-up/email') return { ok: false, json: async () => ({ ok: false, error: 'step_up_unavailable' }) };
      return { ok: true, json: async () => ({ ok: true, requests: [], targets: [], suspensions: [], reports: [], messages: [], alerts: [] }) };
    },
  });

  const overview = f.queue.children.find(item => item.children?.[0]?.textContent === 'Обзор школы');
  const accountPanel = overview.children.find(item => item.tagName === 'section' && item.children?.[0]?.textContent === 'Аккаунты школы');
  const cards = accountPanel.children.filter(item => item.tagName === 'article');
  assert.equal(cards.length, 4);
  const deleteButtons = cards.flatMap(card => card.children.filter(child => child.tagName === 'button'));
  assert.equal(deleteButtons.length, 2);
  assert.deepEqual(deleteButtons.map(button => button.textContent), ['Удалить аккаунт', 'Удалить аккаунт']);
  await deleteButtons[0].listeners.click();
  assert.match(f.status.textContent, /Не удалось подтвердить действие по почте/);
  assert.equal(f.status.children.some(child => child.href), false, 'the UI does not imply an OAuth consent prompt proves reauthentication');

  const deletion = calls.find(call => call.url === `/api/v1/school/accounts/${studentId}` && call.init.method === 'DELETE');
  assert.ok(deletion);
  assert.equal(deletion.init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(deletion.init.body), { confirmation });
  assert.equal(deletionRequests, 1);
  assert.equal(removed.has(studentId), false);
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /#222222 \(Иван Ученик\)/);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /УДАЛИТЬ АККАУНТ УЧАСТНИКА/);
});

test('school suspension UI explains the email step-up flow and fails safely when it is unavailable', async () => {
  const f = fixture(); const calls = [];
  const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await initializeListingModeration({ ...f, promptImpl: () => '123456', fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'admin-a', role: 'school_admin' } }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [{ target_id: target, target_role: 'student', reason: 'Repeated disruption', expires_at: '2099-01-01T00:00:00Z' }] }) };
    if (url === '/api/v1/suspensions/targets') return { ok: true, json: async () => ({ ok: true, targets: [{ id: target, role: 'student', first_name: '<script>', last_name: 'Имя' }] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review' || url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, applications: [], requests: [] }) };
    if (url === `/api/v1/suspensions/${target}` && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      if (body.action === 'issue') return { ok: false, json: async () => ({ ok: false, error: 'fresh_authentication_required' }) };
      if (body.action === 'lift') return { ok: true, json: async () => ({ ok: true, status: 'lifted' }) };
    }
    if (url === '/api/v1/me/step-up/email') return { ok: false, json: async () => ({ ok: false, error: 'step_up_unavailable' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const panel = f.queue.children[0];
  const form = panel.children[2];
  const [targetSelect, duration, reason, submit] = form.children;
  assert.match(panel.children[1].textContent, /одноразовый код на почту аккаунта Яндекс ID/);
  assert.equal(targetSelect.children[1].textContent, '<script> Имя · ученик', 'names are rendered as text');
  targetSelect.value = target; duration.value = '72'; reason.value = 'Repeatedly disrupted the shared school board.';
  await form.listeners.submit({ preventDefault() {} });
  const issue = calls.find(call => call.init.method === 'PATCH' && JSON.parse(call.init.body).action === 'issue');
  assert.equal(issue.url, `/api/v1/suspensions/${target}`);
  assert.deepEqual(JSON.parse(issue.init.body), { action: 'issue', duration_hours: 72, reason: reason.value });
  assert.match(f.status.textContent, /Не удалось подтвердить действие по почте/);
  assert.equal(f.status.children.some(child => child.href), false);
  const activeCard = f.queue.children.find(card => card.children.some(child => child.textContent?.startsWith('Причина:')));
  const lift = activeCard.children.at(-1);
  await lift.listeners.click();
  const liftCall = calls.find(call => call.init.method === 'PATCH' && JSON.parse(call.init.body).action === 'lift');
  assert.equal(liftCall.url, `/api/v1/suspensions/${target}`);
});

test('suspension issue and role revocation retry only after email step-up succeeds', async () => {
  const f = fixture(); const calls = [];
  const suspensionTarget = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const roleTarget = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let verified = false;
  f.document.defaultView = { confirm: () => true };
  await initializeListingModeration({ ...f, promptImpl: () => '123456', confirmImpl: () => true, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: 'Объявление', description: 'Текст', category: 'Учёба', price_text: 'Бесплатно' }] }) };
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', role: 'school_admin' } }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/suspensions/targets') return { ok: true, json: async () => ({ ok: true, targets: [{ id: suspensionTarget, role: 'student', first_name: 'Ученик' }] }) };
    if (url === '/api/v1/role-management/targets') return { ok: true, json: async () => ({ ok: true, targets: [{ id: roleTarget, role: 'council_member', first_name: 'Член', last_name: 'Совета' }] }) };
    if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url === '/api/v1/school/ideas/workflow') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url === '/api/v1/event-registrations/review' || url === '/api/v1/profile-requests/review'
      || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, applications: [], requests: [] }) };
    if (url === '/api/v1/me/step-up/email') {
      if (JSON.parse(init.body).action === 'send') return { ok: true, json: async () => ({ ok: true }) };
      verified = true; return { ok: true, json: async () => ({ ok: true }) };
    }
    if ((url === `/api/v1/suspensions/${suspensionTarget}` || url === `/api/v1/role-management/${roleTarget}`) && init.method === 'PATCH') {
      if (!verified) return { ok: false, json: async () => ({ ok: false, error: 'fresh_authentication_required' }) };
      return { ok: true, json: async () => ({ ok: true }) };
    }
    throw new Error(`unexpected route ${url}`);
  } });

  const suspensionPanel = f.queue.children.find(card => card.children[0]?.textContent === 'Временное ограничение действий аккаунта');
  const suspensionForm = suspensionPanel.children.find(child => child.tagName === 'form');
  suspensionForm.children[0].value = suspensionTarget;
  suspensionForm.children[1].value = '72';
  suspensionForm.children[2].value = 'Повторные нарушения правил школы.';
  await suspensionForm.listeners.submit({ preventDefault() {} });
  assert.equal(calls.filter(call => call.url === `/api/v1/suspensions/${suspensionTarget}` && call.init.method === 'PATCH').length, 2);
  assert.equal(calls.filter(call => call.url === '/api/v1/me/step-up/email').length, 2);

  const roleSection = f.queue.children.find(card => card.children[0]?.textContent === 'Управление полномочиями школы');
  assert.ok(roleSection, 'the role management section should render');
  const roleRow = roleSection.children.find(child => child.tagName === 'div');
  const revoke = roleRow?.children.find(child => child.tagName === 'button');
  assert.ok(revoke, 'the school role revoke action should be visible');
  await revoke.listeners.click();
  assert.ok(calls.some(call => call.url === '/api/v1/me/step-up/email'), 'sensitive role changes must request the one-time confirmation');
  const roleChangeCalls = calls.filter(call => call.url.startsWith('/api/v1/role-management/') && call.init.method === 'PATCH');
  assert.equal(roleChangeCalls.length, 1, 'a denied role change is retried only once after confirmation');
  assert.match(roleChangeCalls[0].url, /^\/api\/v1\/role-management\/[0-9a-f-]{36}$/i);
});

test('school admins are told when suspension status could not be loaded instead of seeing a false empty result', async () => {
  const f = fixture();
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/suspensions') return { ok: false, json: async () => ({ ok: false }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.match(f.status.textContent, /не удалось загрузить действующие ограничения/);
});

test('staff can confirm or reject a pending event application using safe text rendering', async () => {
  const f = fixture();
  const eventId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const calls = [];
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [{ event_id: eventId, event_title: '<b>Событие</b>', user_id: userId, status: 'pending', first_name: 'Аня', last_name: 'Иванова', class_name: '8А', person_type: 'student' }] }) };
    if (url === '/api/v1/profile-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/staff-verifications') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const card = f.queue.children[0];
  assert.equal(card.children[0].textContent, '<b>Событие</b>');
  assert.equal(card.children[1].textContent, 'Заявка: Аня Иванова · ученик · 8А');
  const actions = card.children[2].children;
  assert.deepEqual(actions.map(button => button.textContent), ['Подтвердить заявку', 'Отклонить заявку']);
  await actions[1].listeners.click();
  const decision = calls.find(call => call.url === `/api/v1/listings/${eventId}/registrations/${userId}`);
  assert.equal(decision.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(decision.init.body), { decision: 'reject' });
});

test('only school admins see profile access requests and approve them as students', async () => {
  const f = fixture();
  const requestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const calls = [];
  let pending = true;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review') return { ok: true, json: async () => ({ ok: true, requests: pending ? [{ request_id: requestId, first_name: '<Аня>', last_name: 'Иванова', class_name: '8А', person_type: 'student' }] : [] }) };
    if (url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === `/api/v1/profile-requests/${requestId}`) { pending = false; return { ok: true, json: async () => ({ ok: true, status: 'approved' }) }; }
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const card = f.queue.children[0];
  assert.equal(card.children[0].textContent, '<Аня> Иванова');
  const actions = card.children.at(-1).children;
  assert.deepEqual(actions.map(button => button.textContent), ['Одобрить профиль', 'Отклонить заявку']);
  await actions[0].listeners.click();
  const patch = calls.find(call => call.url === `/api/v1/profile-requests/${requestId}`);
  assert.equal(patch.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(patch.init.body), { decision: 'approve' });
});

test('school role request review is claimed before only its reviewer can decide', async () => {
  const f = fixture(); const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; const calls = []; let state = 'pending';
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'admin-a', role: 'school_admin' } }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: state === 'approved' ? [] : [{
      request_id: id, requested_role: 'school_admin', status: state, account_code: '123ABC',
      applicant_name: '<unsafe applicant>', class_name: '8А', review_started_by_me: state === 'reviewing',
    }] }) };
    if (url === '/api/v1/school/admin/safety-reports') return { ok: true, json: async () => ({ ok: true, reports: [] }) };
    if (url === '/api/v1/messages/moderation') return { ok: true, json: async () => ({ ok: true, messages: [] }) };
    if (url === '/api/v1/school/ideas') return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
    if (url === `/api/v1/role-requests/${id}`) { state = init.body.includes('start_review') ? 'reviewing' : 'approved'; return { ok: true, json: async () => ({ ok: true }) }; }
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const findCard = () => f.queue.children.flatMap(item => item.children).find(item => item.children?.[0]?.textContent?.startsWith('Запрос:'));
  let card = findCard();
  assert.equal(card.children[1].textContent, '<unsafe applicant> · класс 8А · аккаунт #123ABC');
  assert.equal(card.children[1].tagName, 'p', 'the applicant name is rendered in a text-only paragraph');
  assert.equal(card.children[1].children.length, 0, 'untrusted profile text is never interpreted as markup');
  let actions = card.children.at(-1).children;
  assert.deepEqual(actions.map(button => button.textContent), ['Начать рассмотрение']);
  await actions[0].listeners.click();
  card = findCard(); actions = card.children.at(-1).children;
  assert.deepEqual(actions.map(button => button.textContent), ['Одобрить роль', 'Отклонить']);
  await actions[0].listeners.click();
  const writes = calls.filter(call => call.url === `/api/v1/role-requests/${id}`);
  assert.deepEqual(writes.map(call => JSON.parse(call.init.body)), [{ action: 'start_review' }, { decision: 'approve' }]);
  assert.equal(f.status.textContent, 'Не удалось загрузить школьные идеи.');
});

test('unreviewed student messages appear only in the same-school admin queue until approved', async () => {
  const f = fixture(); const calls = [];
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let pending = true;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === `/api/v1/messages/moderation/${id}` && init.method === 'PATCH') { pending = false; return { ok: true, json: async () => ({ ok: true }) }; }
    if (url === '/api/v1/messages/moderation') return { ok: true, json: async () => ({ ok: true, messages: pending ? [{ id, sender_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', body: '<img src=x onerror=alert(1)>', created_at: '2026-11-14T10:00:00Z' }] : [] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/school/admin/safety-reports') return { ok: true, json: async () => ({ ok: true, reports: [] }) };
    return { ok: true, json: async () => ({ ok: true, targets: [] }) };
  } });
  let reviewPanel = f.queue.children.find(item => item.children[0]?.textContent === 'Сообщения на школьной проверке');
  assert.ok(reviewPanel);
  const card = reviewPanel.children[1];
  assert.equal(card.children[1].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(card.children[1].tagName, 'p');
  const actions = card.children.at(-1).children;
  assert.deepEqual(actions.map(button => button.textContent), ['Одобрить и доставить', 'Отклонить']);
  await actions[0].listeners.click();
  const write = calls.find(call => call.url === `/api/v1/messages/moderation/${id}`);
  assert.equal(write.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(write.init.body), { decision: 'approve' });
  reviewPanel = f.queue.children.find(item => item.children[0]?.textContent === 'Сообщения на школьной проверке');
  assert.equal(reviewPanel.children[1].textContent, 'Сообщений на проверке нет.');
});

test('school safety reports render as text and can be acknowledged through the RU API', async () => {
  const f = fixture(); const calls = [];
  const fingerprint = 'a'.repeat(64);
  let pending = true;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/school/admin/safety-reports' && init.method === 'PATCH') { pending = false; return { ok: true, json: async () => ({ ok: true }) }; }
    if (url === '/api/v1/school/admin/safety-reports') return { ok: true, json: async () => ({ ok: true, reports: pending ? [{
      fingerprint, source_kind: 'message', category: 'targeted_harassment', severity: 'high', occurrences: 3,
      actor: { first_name: '<Аня>', last_name: 'Тест', account_code: 'AB12CD', role: 'student', class_name: '8А' }, target: null,
      evidence_excerpt: '<img src=x onerror=alert(1)>', source_origin: 'messages', repeated: true,
      first_seen: '2026-11-13T10:00:00Z', last_seen: '2026-11-14T10:00:00Z',
    }] : [] }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    return { ok: true, json: async () => ({ ok: true, targets: [] }) };
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Сигналы безопасности');
  assert.ok(panel);
  assert.match(panel.children[1].textContent, /записывает локально обнаруженные угрозы и дискриминацию/);
  assert.match(panel.children[2].textContent, /Новых групп сигналов: 1 · повышенное внимание: 1/);
  const badge = f.document.getElementById('ruSafetyBadge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '1');
  const card = panel.children[3];
  assert.match(card.children[1].textContent, /повторяется/);
  assert.equal(card.children[2].textContent, 'Участник: <Аня> Тест · 8А класс · Ученик · #AB12CD · Затронут: Неизвестно');
  assert.equal(card.children[3].textContent, 'Фрагмент: <img src=x onerror=alert(1)>');
  assert.equal(card.children[3].tagName, 'p');
  assert.ok(card.children.some(item => item.textContent.startsWith('Период:')));
  await card.children.at(-1).listeners.click();
  const write = calls.find(call => call.url === '/api/v1/school/admin/safety-reports' && call.init.method === 'PATCH');
  assert.deepEqual(JSON.parse(write.init.body), { fingerprint, category: 'targeted_harassment', source_kind: 'message' });
  const refreshedPanel = f.queue.children.find(item => item.children[0]?.textContent === 'Сигналы безопасности');
  assert.equal(refreshedPanel.children.length, 3, 'acknowledged report is removed after reload');
  assert.equal(badge.hidden, true);
});

test('council member submits a same-school removal request and sees personal history', async () => {
  const f = fixture(); const calls = [];
  const targetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let posted = false;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'council-id', role: 'council_member' } }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/deletion-requests/targets') return { ok: true, json: async () => ({ ok: true, targets: [{ id: targetId, role: 'student', first_name: '<Аня>', last_name: 'Тест' }] }) };
    if (url === '/api/v1/deletion-requests' && init.method === 'GET') return { ok: true, json: async () => ({ ok: true, requests: posted ? [{ request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'pending', reason: '<script>тест</script>' }] : [] }) };
    if (url === '/api/v1/deletion-requests' && init.method === 'POST') { posted = true; return { ok: true, json: async () => ({ ok: true, request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }) }; }
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(f.document.getElementById('ruDeletionRequestSubmit').hidden, false);
  const select = f.document.getElementById('ruDeletionTarget');
  assert.equal(select.children[1].textContent, '<Аня> Тест · ученик');
  select.value = targetId;
  f.document.getElementById('ruDeletionReason').value = 'Несколько спам-публикаций в школьном чате.';
  await f.document.getElementById('ruDeletionRequestForm').listeners.submit({ preventDefault() {} });
  const post = calls.find(call => call.url === '/api/v1/deletion-requests' && call.init.method === 'POST');
  assert.deepEqual(JSON.parse(post.init.body), { target_id: targetId, reason_code: 'spam', reason: 'Несколько спам-публикаций в школьном чате.' });
  assert.match(f.document.getElementById('ruDeletionRequestStatus').textContent, /Аккаунт не удалён/);
  const renderedReason = f.document.getElementById('ruDeletionOwnRequests').children[0].children[1];
  assert.equal(renderedReason.textContent, '<script>тест</script>');
});

test('school administrator can reject a request and also sees a separately confirmed deletion action', async () => {
  const f = fixture(); const calls = [];
  const requestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let pending = true;
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/deletion-requests/review') return { ok: true, json: async () => ({ ok: true, requests: pending ? [{ request_id: requestId, target_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', target_role: 'student', reason_code: 'spam', reason: 'Повторяющиеся спам-публикации.' }] : [] }) };
    if (url === `/api/v1/deletion-requests/${requestId}` && init.method === 'PATCH') { pending = false; return { ok: true, json: async () => ({ ok: true, status: 'rejected' }) }; }
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(f.document.getElementById('ruDeletionRequestReview').hidden, false);
  const card = f.document.getElementById('ruDeletionReviewQueue').children[0];
  assert.equal(card.children[2].textContent, 'Причина: Повторяющиеся спам-публикации.');
  const actions = card.children[3].children;
  assert.deepEqual(actions.map(button => button.textContent), ['Отклонить обращение', 'Одобрить и удалить аккаунт']);
  await actions[0].listeners.click();
  const patch = calls.find(call => call.url === `/api/v1/deletion-requests/${requestId}`);
  assert.deepEqual(JSON.parse(patch.init.body), { decision: 'reject' });
  assert.equal(f.document.getElementById('ruDeletionReviewQueue').children.length, 0);
});

test('school administrator approval requires the exact browser confirmation before deleting a requested account', async () => {
  const f = fixture(); const calls = [];
  const requestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let pending = true; let confirmation = 'УДАЛИТЬ АККАУНТ УЧАСТНИКА';
  f.document.defaultView = { confirm: () => true, prompt: () => confirmation };
  await initializeListingModeration({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/listings/moderation') return { ok: true, json: async () => ({ ok: true, listings: [] }) };
    if (url === '/api/v1/event-registrations/review') return { ok: true, json: async () => ({ ok: true, applications: [] }) };
    if (url === '/api/v1/profile-requests/review' || url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [] }) };
    if (url === '/api/v1/suspensions') return { ok: true, json: async () => ({ ok: true, suspensions: [] }) };
    if (url === '/api/v1/deletion-requests/review') return { ok: true, json: async () => ({ ok: true, requests: pending ? [{ request_id: requestId, target_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', target_role: 'student', reason_code: 'spam', reason: 'Повторяющиеся спам-публикации.' }] : [] }) };
    if (url === `/api/v1/deletion-requests/${requestId}` && init.method === 'PATCH') {
      pending = false; return { ok: true, json: async () => ({ ok: true, deleted: true }) };
    }
    throw new Error(`unexpected route ${url}`);
  } });
  const actions = f.document.getElementById('ruDeletionReviewQueue').children[0].children[3].children;
  assert.equal(actions[1].textContent, 'Одобрить и удалить аккаунт');
  confirmation = 'удалить';
  await actions[1].listeners.click();
  assert.equal(calls.some(call => call.url === `/api/v1/deletion-requests/${requestId}` && call.init.method === 'PATCH'), false);
  assert.match(f.document.getElementById('ruDeletionReviewStatus').textContent, /не совпала/);
  confirmation = 'УДАЛИТЬ АККАУНТ УЧАСТНИКА';
  await actions[1].listeners.click();
  const patch = calls.find(call => call.url === `/api/v1/deletion-requests/${requestId}` && call.init.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch.init.body), { decision: 'approve', confirmation: 'УДАЛИТЬ АККАУНТ УЧАСТНИКА' });
  assert.equal(f.document.getElementById('ruDeletionReviewQueue').children.length, 0);
});

test('school administrators can load further message review pages and retry failures', async () => {
  const f = fixture();
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const sender = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let attempts = 0;
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    const response = body => ({ ok: true, json: async () => body });
    if (url === '/api/v1/me') return response({ ok: true, profile: { role: 'school_admin' } });
    if (url === '/api/v1/messages/moderation') return response({ ok: true, has_more: true, next_cursor: 'cursor',
      messages: [{ id: first, sender_id: sender, body: 'Первая' }] });
    if (url.startsWith('/api/v1/messages/moderation?after=')) {
      if (++attempts === 1) return { ok: false, json: async () => null };
      return response({ ok: true, has_more: false, messages: [{ id: second, sender_id: sender, body: 'Следующая' }] });
    }
    const arrays = { listings: [], applications: [], requests: [], suspensions: [], targets: [], reports: [], ideas: [],
      users: [], audit: [], deletion_requests: [] };
    return response({ ok: true, ...arrays });
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Сообщения на школьной проверке');
  const more = panel.children.find(item => item.textContent === 'Загрузить следующие сообщения');
  assert.ok(more);
  await more.listeners.click();
  assert.equal(more.hidden, false);
  await more.listeners.click();
  assert.equal(more.hidden, true);
  assert.ok(panel.children.find(item => item.className === 'ru-moderation-pages').children
    .some(item => item.children[1]?.textContent === 'Следующая'));
});

test('school idea review loads older pages and hides unapproved text from council', async () => {
  const f = fixture();
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const idea = (id, text, ai_status) => ({ id, text, ai_status, image_status: 'none', image_keys: [] });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    const response = body => ({ ok: true, json: async () => body });
    if (url === '/api/v1/me') return response({ ok: true, profile: { role: 'council_member' } });
    if (url === '/api/v1/school/ideas') return response({ ok: true, ideas: [idea(first, 'Первая', 'approved')], has_more: true, next_cursor: 'cursor' });
    if (url === '/api/v1/school/ideas?before=cursor') return response({ ok: true, has_more: false,
      ideas: [idea(second, 'Следующая', 'approved'), idea(first, 'Скрытая', 'pending')] });
    return response({ ok: true, listings: [], applications: [], requests: [], suspensions: [], ideas: [], reports: [] });
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Школьные идеи и фотографии');
  const more = panel.children.find(item => item.textContent === 'Загрузить следующие идеи');
  assert.ok(more);
  await more.listeners.click();
  assert.equal(more.hidden, true);
  const extra = panel.children.find(item => item.className === 'ru-moderation-pages');
  assert.equal(extra.children.length, 1);
  assert.equal(extra.children[0].children[0].textContent, 'Следующая');
});

test('workflow loads further pages without offering partial bulk deletion', async () => {
  const f = fixture(); const calls = [];
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const reply = body => ({ ok: true, json: async () => body });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    calls.push(url);
    if (url === '/api/v1/me') return reply({ ok: true, profile: { role: 'school_admin' } });
    if (url === '/api/v1/school/ideas/workflow') return reply({ ok: true, has_more: true, next_cursor: 'cursor', ideas: [{ id: first, text: 'Первая', admin_status: 'done', is_own: false }] });
    if (url === '/api/v1/school/ideas/workflow?before=cursor') return reply({ ok: true, has_more: false, ideas: [{ id: second, text: 'Вторая', admin_status: 'new', is_own: true }] });
    return reply({ ok: true, listings: [], ideas: [], applications: [], requests: [], targets: [], suspensions: [], reports: [], messages: [], users: [], audit: [], deletion_requests: [] });
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Работа с одобренными идеями');
  const all = panel.children.find(item => item.className === 'ru-idea-workflow-all');
  assert.equal(all.children.some(item => item.textContent.startsWith('Очистить:')), false);
  const more = all.children.find(item => item.textContent === 'Загрузить следующие статусы');
  await more.listeners.click();
  assert.equal(more.hidden, true);
  assert.equal(all.children.find(item => item.className === 'ru-moderation-pages').children[0].children[0].textContent, 'Вторая');
  assert.ok(calls.includes('/api/v1/school/ideas/workflow?before=cursor'));
});

test('idea folders request server-filtered pages and ignore a response from a previous folder', async () => {
  const f = fixture(), calls = [];
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const reply = body => ({ ok: true, json: async () => body });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    calls.push(url);
    if (url === '/api/v1/me') return reply({ ok: true, profile: { role: 'council_member' } });
    if (url.endsWith('workflow?status=new')) return delayed;
    if (url.endsWith('workflow?status=done')) return reply({ ok: true, has_more: true, next_cursor: 'next',
      ideas: [{ id, text: 'Выполненная идея', admin_status: 'done', is_own: false }] });
    if (url.endsWith('workflow?status=done&before=next')) return reply({ ok: true, has_more: false, ideas: [] });
    return reply({ ok: true, listings: [], ideas: [], requests: [], targets: [], suspensions: [], reports: [], messages: [], users: [], audit: [], deletion_requests: [] });
  } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Работа с одобренными идеями');
  const folders = panel.children.find(item => item.className === 'ru-moderation-actions');
  const content = panel.children.find(item => item.className === 'ru-idea-workflow-folder');
  folders.children[1].listeners.click();
  folders.children[3].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  release(reply({ ok: true, ideas: [{ id, text: 'Устаревшая', admin_status: 'new', is_own: false }] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(content.children[0].children[0].children[0].textContent, 'Выполненная идея');
  await content.children[2].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('/api/v1/school/ideas/workflow?status=done&before=next'));
  assert.equal(content.children[2].hidden, true);
  assert.equal(folders.children[3]['aria-pressed'], 'true');
});

test('school administrators can load target pages for restrictions and role management', async () => {
  const f = fixture();
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const reply = body => ({ ok: true, json: async () => body });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return reply({ ok: true, profile: { role: 'school_admin' } });
    if (url === '/api/v1/suspensions/targets' || url === '/api/v1/role-management/targets')
      return reply({ ok: true, targets: [{ id: first, role: 'council_member', first_name: 'Первый' }], has_more: true, next_after: first });
    if (url.endsWith('?after=' + first))
      return reply({ ok: true, targets: [{ id: second, role: 'council_member', first_name: 'Второй' }], has_more: false });
    return reply({ ok: true, listings: [], ideas: [], applications: [], requests: [], targets: [], suspensions: [], reports: [], messages: [], users: [], audit: [], deletion_requests: [] });
  } });
  const panels = f.queue.children.filter(panel => panel.children.some(child => child.textContent === 'Загрузить следующих пользователей'));
  assert.equal(panels.length, 2);
  for (const panel of panels) {
    const more = panel.children.find(child => child.textContent === 'Загрузить следующих пользователей');
    await more.listeners.click(); assert.equal(more.hidden, true);
  }
  const rolePanel = panels.find(panel => panel.children[0].textContent === 'Управление полномочиями школы');
  assert.ok(rolePanel.children.some(row => row.children[0]?.textContent?.includes('Второй')));
});

test('clearing an idea folder collects all pages before confirmed status-guarded deletion', async () => {
  const f = fixture(), calls = [], deletes = [];
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const admin = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let confirmed = 0, removed = false;
  const reply = body => ({ ok: true, json: async () => body });
  await initializeListingModeration({ ...f, confirmImpl: () => { confirmed++; return true; }, promptImpl: () => 'УДАЛИТЬ ИДЕЮ ШКОЛЫ',
    fetchImpl: async (url, options = {}) => {
      calls.push(url);
      if (options.method === 'DELETE') { deletes.push([url, JSON.parse(options.body)]); return reply({ ok: true }); }
      if (url === '/api/v1/me') return reply({ ok: true, profile: { id: admin, school_id: 'school-a', role: 'school_admin' } });
      if (url === '/api/v1/school/ideas/workflow?status=done') return reply({ ok: true,
        ideas: removed ? [] : [{ id: first, text: 'Первая', admin_status: 'done', is_own: false }], has_more: !removed, next_cursor: 'next' });
      if (url === '/api/v1/school/ideas/workflow?status=done&before=next') {
        removed = true;
        return reply({ ok: true, ideas: [{ id: second, text: 'Вторая', admin_status: 'done', is_own: true }], has_more: false });
      }
      return reply({ ok: true, listings: [], ideas: [], applications: [], requests: [], targets: [], suspensions: [], reports: [], messages: [], users: [], audit: [], deletion_requests: [], has_more: false });
    } });
  const panel = f.queue.children.find(item => item.children[0]?.textContent === 'Работа с одобренными идеями');
  const folders = panel.children.find(item => item.className === 'ru-moderation-actions');
  await folders.children[3].listeners.click(); await new Promise(resolve => setImmediate(resolve));
  const content = panel.children.find(item => item.className === 'ru-idea-workflow-folder');
  const clear = content.children.find(item => item.textContent === 'Очистить всю папку');
  assert.ok(clear);
  await clear.listeners.click();
  assert.equal(confirmed, 1);
  assert.deepEqual(deletes, [
    ['/api/v1/ideas/' + first, { expected_status: 'done', confirmation: 'УДАЛИТЬ ИДЕЮ ШКОЛЫ' }],
    ['/api/v1/ideas/' + second, { expected_status: 'done' }],
  ]);
  assert.ok(calls.includes('/api/v1/school/ideas/workflow?status=done&before=next'));
});

test('event review queue loads subsequent pages and rejects repeated cursors', async () => {
  const f = fixture();
  const event = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222';
  const cursor = '123.' + event + '.' + user;
  const application = { event_id: event, user_id: user, event_title: 'Первая', status: 'pending', first_name: 'Тест' };
  const response = body => ({ ok: true, json: async () => ({ ok: true, ...body }) });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return response({ profile: { role: 'council_member' } });
    if (url === '/api/v1/event-registrations/review') return response({ applications: [application], has_more: true, next_cursor: cursor });
    if (url.startsWith('/api/v1/event-registrations/review?')) return response({ applications: [{ ...application, event_title: 'Вторая' }], has_more: true, next_cursor: cursor });
    return response({ listings: [], requests: [] });
  } });
  const more = f.queue.children.find(child => child.textContent === 'Ещё заявки на мероприятия');
  assert.ok(more);
  await more.listeners.click();
  const notice = f.queue.children.find(child => child.textContent?.includes('Не удалось загрузить заявки'));
  assert.ok(notice);
});

test('moderators can load the next page of pending listings', async () => {
  const f = fixture();
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const cursor = '123.' + id;
  const response = body => ({ ok: true, json: async () => ({ ok: true, ...body }) });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return response({ profile: { role: 'council_member' } });
    if (url === '/api/v1/listings/moderation') return response({ listings: [{ id, title: 'Первое', description: 'Тест' }], has_more: true, next_cursor: cursor });
    if (url === '/api/v1/listings/moderation?before=' + cursor) return response({ listings: [{ id: other, title: 'Второе', description: 'Тест' }], has_more: false, next_cursor: null });
    return response({ applications: [], requests: [] });
  } });
  const more = f.queue.children.find(child => child.textContent === 'Ещё объявления на проверке');
  assert.ok(more);
  await more.listeners.click();
  const extra = f.queue.children.find(child => child.className === 'ru-listing-review-pages');
  assert.equal(extra.children[0].children[0].textContent, 'Второе');
  assert.equal(more.hidden, true);
});

test('role review loads subsequent pages and retries failures without duplicating cards', async () => {
  const f = fixture(), first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const cursor = '1760000000000000.' + first;
  let attempts = 0;
  const row = id => ({ request_id: id, requested_role: 'council_member', status: 'pending', applicant_name: 'Тест' });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { role: 'school_admin' } }) };
    if (url === '/api/v1/role-requests/review') return { ok: true, json: async () => ({ ok: true, requests: [row(first)], has_more: true, next_cursor: cursor }) };
    if (url.startsWith('/api/v1/role-requests/review?after=')) {
      assert.equal(decodeURIComponent(url.split('after=')[1]), cursor);
      if (++attempts === 1) return { ok: false, json: async () => null };
      return { ok: true, json: async () => ({ ok: true, requests: [row(first), row(second)], has_more: false, next_cursor: null }) };
    }
    return { ok: true, json: async () => ({ ok: true, listings: [], applications: [], requests: [], suspensions: [], targets: [], reports: [], messages: [], ideas: [], users: [], audit: [], deletion_requests: [] }) };
  } });
  const list = f.queue.children.find(item => item.children.some(child => child.textContent === 'Загрузить следующие заявки на роль'));
  const more = list.children.find(item => item.textContent === 'Загрузить следующие заявки на роль');
  await more.listeners.click();
  assert.equal(more.hidden, false);
  await more.listeners.click();
  assert.equal(more.hidden, true);
  assert.equal(list.children.filter(item => item.tagName === 'article').length, 2);
});

test('profile and staff review queues load their next pages independently', async () => {
  const f = fixture(), a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const cursor = '1760000000000000.' + a;
  const profile = id => ({ request_id: id, first_name: 'Тест', last_name: id, class_name: '8А', person_type: 'student' });
  const staff = id => ({ user_id: id, first_name: 'Тест', last_name: id, staff_position: 'Учитель' });
  await initializeListingModeration({ ...f, fetchImpl: async url => {
    let body;
    if (url === '/api/v1/me') body = { ok: true, profile: { role: 'school_admin' } };
    else if (url === '/api/v1/profile-requests/review') body = { ok: true, requests: [profile(a)], has_more: true, next_cursor: cursor };
    else if (url === '/api/v1/staff-verifications') body = { ok: true, requests: [staff(a)], has_more: true, next_cursor: a };
    else if (url.startsWith('/api/v1/profile-requests/review?after=')) {
      assert.equal(decodeURIComponent(url.split('after=')[1]), cursor); body = { ok: true, requests: [profile(b)], has_more: false };
    } else if (url.startsWith('/api/v1/staff-verifications?after=')) {
      assert.equal(decodeURIComponent(url.split('after=')[1]), a); body = { ok: true, requests: [staff(b)], has_more: false };
    } else body = { ok: true, listings: [], applications: [], requests: [], suspensions: [], targets: [], reports: [], messages: [], ideas: [], users: [], audit: [], deletion_requests: [] };
    return { ok: true, json: async () => body };
  } });
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const buttons = flatten(f.queue).filter(node => node.tagName === 'button');
  const profileMore = buttons.find(node => node.textContent === 'Загрузить следующие школьные профили');
  const staffMore = buttons.find(node => node.textContent === 'Загрузить следующие заявки сотрудников');
  await profileMore.listeners.click(); await staffMore.listeners.click();
  assert.equal(profileMore.hidden, true); assert.equal(staffMore.hidden, true);
  assert.ok(flatten(f.queue).some(node => node.textContent === 'Тест ' + b));
  assert.ok(flatten(f.queue).some(node => node.textContent === 'Тест ' + b + ' · Учитель'));
});
