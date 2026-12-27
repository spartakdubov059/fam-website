import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeAvatarWorkflow } from '../../web/avatar-workflow.js';

class Element {
  constructor(tagName = 'div') { this.tagName = tagName; this.children = []; this.listeners = {}; this.hidden = false; this.textContent = ''; this.dataset = {}; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  setAttribute(name, value) { this[name] = value; }
  reset() { this.wasReset = true; }
}

function fixture() {
  const elements = {
    ruAvatarWorkflow: new Element('section'),
    ruAvatarReviewQueue: new Element('div'),
    ruModeration: new Element('section'),
  };
  elements.ruAvatarWorkflow.hidden = true;
  elements.ruModeration.hidden = true;
  return { elements, document: { getElementById: id => elements[id], createElement: tag => new Element(tag) } };
}

const student = { id: '11111111-1111-4111-8111-111111111111', role: 'student' };
const staff = { id: '22222222-2222-4222-8222-222222222222', role: 'school_admin' };
const photoUrl = '/api/v1/avatars/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/photo';

test('avatar uploads the prepared gateway image with its actual content type', async () => {
  const f = fixture();
  const original = { type: 'image/png', size: 2 * 1024 * 1024 };
  const prepared = { type: 'image/webp', size: 1000 };
  let uploaded;
  await initializeAvatarWorkflow({ ...f, prepareUploadImage: async file => {
    assert.equal(file, original); return prepared;
  }, fetchImpl: async (url, init) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
    if (url === '/api/v1/avatars/media/pending') {
      uploaded = init;
      return { ok: true, json: async () => ({ image: { key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
    }
    if (url === '/api/v1/me/avatar') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(url);
  } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  const input = form.children[0].children[0];
  input.files = [original];
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(uploaded.body, prepared);
  assert.equal(uploaded.headers['content-type'], 'image/webp');
});

test('RU avatar form uploads privately and submits the Russian review route', async () => {
  const f = fixture(); const calls = [];
  const file = { type: 'image/png', size: 42, name: 'synthetic.png' };
  await initializeAvatarWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
    if (url === '/api/v1/avatars/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
    if (url === '/api/v1/me/avatar') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.elements.ruAvatarWorkflow;
  assert.equal(section.hidden, false);
  const form = section.children.find(item => item.tagName === 'form');
  const input = form.children[0].children[0]; input.files = [file];
  let prevented = false;
  await form.listeners.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/avatars/media/pending', '/api/v1/me/avatar']);
  assert.equal(calls[1].init.body, file);
  assert.deepEqual(JSON.parse(calls[2].init.body), { image_key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' });
  assert.match(section.children[1].textContent, /отправлено модераторам/);
});

test('RU avatar form deletes its staged upload when the shared quota is exhausted', async () => {
  const f = fixture(); const calls = [];
  await initializeAvatarWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
    if (url === '/api/v1/avatars/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
    if (url === '/api/v1/me/avatar') return { ok: false, status: 429, json: async () => ({ ok: false, error: 'rate_limited' }) };
    if (url === '/api/v1/media/pending/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') return { ok: true, json: async () => ({ ok: true, deleted: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  form.children[0].children[0].files = [{ type: 'image/png', size: 42, name: 'synthetic.png' }];
  await form.listeners.submit({ preventDefault() {} });
  assert.ok(calls.some(call => call.url === '/api/v1/media/pending/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' && call.init.method === 'DELETE'));
});

test('RU staff avatar review uses only validated same-origin image routes and refreshes after approval', async () => {
  const f = fixture(); const calls = []; let queued = true;
  await initializeAvatarWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: staff }) };
    if (url === '/api/v1/avatars/moderation') return { ok: true, json: async () => ({ ok: true, requests: queued ? [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', photo_url: photoUrl, created_at: '2026-11-14T10:00:00Z' },
      { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', photo_url: 'https://evil.example/photo.webp' },
    ] : [] }) };
    if (url === `/api/v1/avatars/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/moderation`) { queued = false; return { ok: true, json: async () => ({ ok: true }) }; }
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(f.elements.ruModeration.hidden, false);
  const reviewPanel = f.elements.ruAvatarReviewQueue.children[0];
  const list = reviewPanel.children.find(item => item.className === 'ru-avatar-review-list');
  assert.equal(list.children.length, 1);
  const card = list.children[0];
  assert.equal(card.children.find(item => item.tagName === 'img').src, photoUrl);
  const actions = card.children.find(item => item.className === 'ru-moderation-actions');
  await actions.children[0].listeners.click();
  assert.ok(calls.some(call => call.url === `/api/v1/avatars/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/moderation` && call.init.method === 'PATCH'));
  assert.match(reviewPanel.children[1].textContent, /нет/);
});

test('RU avatar workflow stays hidden for guests and rejects invalid image types', async () => {
  const guest = fixture();
  await initializeAvatarWorkflow({ ...guest, fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.equal(guest.elements.ruAvatarWorkflow.hidden, true);

  const f = fixture(); let fetchCount = 0;
  await initializeAvatarWorkflow({ ...f, fetchImpl: async () => { fetchCount++; return { ok: true, json: async () => ({ ok: true, profile: student }) }; } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  form.children[0].children[0].files = [{ type: 'image/svg+xml', size: 20 }];
  const result = await form.listeners.submit({ preventDefault() {} });
  assert.equal(result, undefined);
  assert.equal(fetchCount, 1);
  assert.match(f.elements.ruAvatarWorkflow.children[1].textContent, /JPEG, PNG или WebP/);
});

test('avatar review is cleared on navigation and stale responses cannot restore it after logout', async () => {
  const f = fixture(), events = {};
  f.document.defaultView = { addEventListener: (name, handler) => { events[name] = handler; } };
  let releaseReview, reviewStarted;
  const started = new Promise(resolve => { reviewStarted = resolve; });
  const delayed = new Promise(resolve => { releaseReview = resolve; });
  let signedIn = true;
  const initialization = initializeAvatarWorkflow({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return signedIn
      ? { ok: true, json: async () => ({ ok: true, profile: staff }) }
      : { ok: false, status: 401 };
    if (url === '/api/v1/avatars/moderation') { reviewStarted(); return delayed; }
    throw Error('unexpected route');
  } });
  await started;
  events.pagehide();
  assert.equal(f.elements.ruAvatarWorkflow.hidden, true);
  assert.deepEqual(f.elements.ruAvatarReviewQueue.children, []);
  signedIn = false;
  events.pageshow();
  releaseReview({ ok: true, json: async () => ({ ok: true, requests: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', photo_url: photoUrl },
  ] }) });
  await initialization;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.elements.ruAvatarWorkflow.hidden, true);
  assert.deepEqual(f.elements.ruAvatarReviewQueue.children, []);
});

test('avatar identity response arriving after pagehide cannot render a profile', async () => {
  const f = fixture(), events = {};
  f.document.defaultView = { addEventListener: (name, handler) => { events[name] = handler; } };
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const initialization = initializeAvatarWorkflow({ ...f, fetchImpl: () => pending });
  events.pagehide();
  release({ ok: true, json: async () => ({ ok: true, profile: staff }) });
  await initialization;
  assert.equal(f.elements.ruAvatarWorkflow.hidden, true);
  assert.deepEqual(f.elements.ruAvatarWorkflow.children, []);
  assert.deepEqual(f.elements.ruAvatarReviewQueue.children, []);
});

test('lost avatar response retries the same private image without uploading or deleting it', async () => {
  const f = fixture(), posts = [];
  let uploads = 0, deletes = 0;
  await initializeAvatarWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
    if (url === '/api/v1/avatars/media/pending') {
      uploads++;
      return { ok: true, json: async () => ({ ok: true, image: {
        key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
    }
    if (url === '/api/v1/me/avatar') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 1) throw Error('response lost after commit');
      return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    deletes++; throw Error('unexpected request');
  } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  const input = form.children[0].children[0];
  input.files = [{ type: 'image/png', size: 42 }];
  await form.listeners.submit({ preventDefault() {} });
  const retry = form.children.find(item => item.textContent === 'Повторить отправку фото');
  assert.equal(retry.hidden, false);
  input.files = [{ type: 'image/png', size: 50 }];
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retry.hidden, true);
  assert.equal(form.wasReset, undefined);
  assert.equal(uploads, 1); assert.equal(deletes, 0);
  assert.deepEqual(posts[0], posts[1]);
});

test('a stalled avatar submission can retry the same uploaded image', async () => {
  const f = fixture(), posts = [];
  let uploads = 0, signal;
  await initializeAvatarWorkflow({ ...f, requestTimeoutMs: 10, fetchImpl: async (url, init = {}) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
    if (url === '/api/v1/avatars/media/pending') {
      uploads++;
      return { ok: true, json: async () => ({ image: {
        key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
    }
    if (url === '/api/v1/me/avatar') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 1) { signal = init.signal; return { ok: true, json: () => new Promise(() => {}) }; }
      return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    throw Error('unexpected request');
  } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  form.children[0].children[0].files = [{ type: 'image/png', size: 42 }];
  await form.listeners.submit({ preventDefault() {} });
  const retry = form.children.find(item => item.textContent === 'Повторить отправку фото');
  assert.equal(signal.aborted, true);
  assert.equal(retry.hidden, false);
  assert.equal(form.children[1].disabled, false);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads, 1);
  assert.deepEqual(posts[0], posts[1]);
  assert.equal(retry.hidden, true);
});

test('a lost upload response retries the same prepared image and upload id', async () => {
  const f = fixture(), uploads = [];
  let preparations = 0, submissions = 0;
  await initializeAvatarWorkflow({ ...f, requestTimeoutMs: 10, prepareUploadImage: async file => { preparations++; return file; },
    fetchImpl: async (url, init = {}) => {
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
      if (url === '/api/v1/avatars/media/pending') {
        uploads.push(init);
        if (uploads.length === 1) return new Promise(() => {});
        return { ok: true, json: async () => ({ ok: true, image: {
          key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
      }
      if (url === '/api/v1/me/avatar') { submissions++; return { ok: true, json: async () => ({ ok: true, status: 'pending' }) }; }
      throw Error('unexpected request');
    } });
  const form = f.elements.ruAvatarWorkflow.children.find(item => item.tagName === 'form');
  form.children[0].children[0].files = [{ type: 'image/png', size: 42 }];
  await form.listeners.submit({ preventDefault() {} });
  const retry = form.children.find(item => item.textContent === 'Повторить отправку фото');
  assert.equal(uploads[0].signal.aborted, true);
  assert.equal(retry.hidden, false);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preparations, 1); assert.equal(submissions, 1);
  assert.match(uploads[0].headers['x-upload-id'], /^[a-f0-9]{32}$/);
  assert.equal(uploads[0].headers['x-upload-id'], uploads[1].headers['x-upload-id']);
  assert.equal(uploads[0].body, uploads[1].body);
  assert.equal(retry.hidden, true);
});

test('a retried avatar displays an already completed moderation decision', async () => {
  for (const decision of ['approved', 'rejected']) {
    const f = fixture(); let submissions = 0;
    await initializeAvatarWorkflow({ ...f, fetchImpl: async url => {
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: student }) };
      if (url === '/api/v1/avatars/media/pending') return { ok: true, json: async () => ({ ok: true, image: {
        key: 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' } }) };
      if (url === '/api/v1/me/avatar') {
        if (++submissions === 1) throw Error('lost response');
        return { ok: true, json: async () => ({ ok: true, status: decision }) };
      }
      throw Error('unexpected request');
    } });
    const section = f.elements.ruAvatarWorkflow, form = section.children.find(item => item.tagName === 'form');
    form.children[0].children[0].files = [{ type: 'image/png', size: 42 }];
    await form.listeners.submit({ preventDefault() {} });
    form.children.find(item => item.textContent === 'Повторить отправку фото').listeners.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(section.children[1].textContent, decision === 'approved' ? /одобрено/ : /отклонено/);
  }
});

test('staff can load later avatar reviews and reject a repeating cursor', async () => {
  const f = fixture();
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const cursor = '123.' + id;
  const item = id => ({ id, photo_url: '/api/v1/avatars/' + id + '/photo' });
  await initializeAvatarWorkflow({ ...f, fetchImpl: async url => {
    const body = url === '/api/v1/me' ? { profile: staff }
      : url === '/api/v1/avatars/moderation' ? { requests: [item(id)], has_more: true, next_cursor: cursor }
      : { requests: [item(other)], has_more: true, next_cursor: cursor };
    return { ok: true, json: async () => ({ ok: true, ...body }) };
  } });
  const panel = f.elements.ruAvatarReviewQueue.children[0];
  const list = panel.children.find(child => child.className === 'ru-avatar-review-list');
  const more = list.children.find(child => child.textContent === 'Ещё фотографии');
  assert.ok(more);
  await more.listeners.click();
  assert.equal(list.children.filter(child => child.tagName === 'article').length, 1);
  assert.match(panel.children[1].textContent, /Не удалось загрузить/);
});
