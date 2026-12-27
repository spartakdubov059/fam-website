import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeListingSubmission, prepareListingUploadImage } from '../../web/listing-submit.js';
import { MAX_GATEWAY_IMAGE_BYTES } from '../../web/gateway-image.js';

test('gateway image threshold reserves space for base64 and the request envelope', async () => {
  assert.ok(Math.ceil(MAX_GATEWAY_IMAGE_BYTES / 3) * 4 + 16_384 < 2_500_000);
  const small = { size: MAX_GATEWAY_IMAGE_BYTES };
  assert.equal(await prepareListingUploadImage(small), small);
  await assert.rejects(prepareListingUploadImage({ size: 2 * 1024 * 1024 },
    { createImageBitmapImpl: null }), error => error.code === 'image_compression_unavailable');
});

function fixture(file = { type: 'image/png', size: 100, name: 'synthetic.png' }) {
  const shellChildren = [];
  const listeners = {};
  const category = { value: 'Учёба', options: ['Вещи', 'Услуги', 'Творчество', 'Учёба', 'Мероприятия'].map(value => ({ value })), listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  const values = { title: 'Книга', description: 'Синтетическое описание', category: 'Учёба', price_text: '' };
  const form = { hidden: true, elements: { photo: { files: file ? [file] : [] }, category }, children: [],
    setAttribute(name, value) { this[name] = value; },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    append(child) { this.children.push(child); const collect = node => { if (node.name) this.elements[node.name] = node; for (const nested of node.children || []) collect(nested); }; collect(child); },
    querySelector: () => ({ disabled: false }), reset: () => { form.wasReset = true; }, parentElement: { append: child => shellChildren.push(child) } };
  const status = { textContent: '' };
  const login = { hidden: false };
  const logout = { hidden: true, addEventListener: (name, fn) => { logout.handler = fn; } };
  const onboarding = { hidden: true, append: child => shellChildren.push(child) };
  const document = { getElementById: id => ({ ruListingForm: form, ruSubmitStatus: status, ruLogout: logout, ruProfileOnboarding: onboarding })[id],
    querySelector: () => login,
    createElement: tag => ({ tagName: tag, children: [], listeners: {}, append(...nodes) { this.children.push(...nodes); },
      addEventListener(name, handler) { this.listeners[name] = handler; }, setAttribute(name, value) { this[name] = value; },
      remove() { const index = shellChildren.indexOf(this); if (index >= 0) shellChildren.splice(index, 1); },
      querySelector(selector) { return selector.includes('button') ? { disabled: false } : this.children.find(child => child.role === 'status'); },
      reset() { this.wasReset = true; } }) };
  class FormDataMock { get(name) { return values[name] ?? form.elements[name]?.value ?? ''; } }
  return { document, form, status, login, logout, onboarding, listeners, shellChildren, values, FormDataCtor: FormDataMock };
}

test('invalid uploaded images get actionable feedback for listings and ideas', async () => {
  const f = fixture();
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url.endsWith('/media/pending')) return { ok: false, status: 400, json: async () => ({ error: 'invalid_image' }) };
    throw Error('unexpected request');
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(f.status.textContent, /Выберите другой файл/);
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const form = section.children[2];
  form.elements = { idea: { value: 'Синтетическое предложение' }, idea_images: { files: [{ type: 'image/png', size: 100 }] } };
  await form.listeners.submit({ preventDefault() {} });
  assert.match(form.children.find(child => child.role === 'status').textContent, /Выберите другой файл/);
});

test('listing and idea explain contact-data rejection without echoing private text', async () => {
  const f = fixture(null);
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/listings' || url === '/api/v1/ideas')
      return { ok: false, status: 400, json: async () => ({ ok: false, code: 'personal_contact_data' }) };
    throw Error('unexpected request');
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(f.status.textContent, /Уберите телефон, почту/);
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const form = section.children[2];
  form.elements = { idea: { value: 'Синтетическое предложение' }, idea_images: { files: [] } };
  await form.listeners.submit({ preventDefault() {} });
  assert.match(form.children.find(child => child.role === 'status').textContent, /Уберите телефон, почту/);
  assert.equal(form.wasReset, undefined);
});

test('large listing photos are resized locally to fit the Russian gateway request limit', async () => {
  const file = { type: 'image/jpeg', size: 3 * 1024 * 1024 };
  let closed = false;
  let dimensions;
  const canvas = {
    getContext: () => ({ drawImage: (_bitmap, _x, _y, width, height) => { dimensions = [width, height]; } }),
    toBlob: (resolve, type, quality) => resolve({ type, size: quality > 0.72 ? 2.4 * 1024 * 1024 : 1.7 * 1024 * 1024 }),
  };
  const prepared = await prepareListingUploadImage(file, {
    document: { createElement: tag => { assert.equal(tag, 'canvas'); return canvas; } },
    createImageBitmapImpl: async (input, options) => {
      assert.equal(input, file);
      assert.deepEqual(options, { imageOrientation: 'from-image' });
      return { width: 4000, height: 3000, close: () => { closed = true; } };
    },
  });
  assert.deepEqual(dimensions, [1600, 1200]);
  assert.equal(prepared.type, 'image/webp');
  assert.equal(prepared.size, 1.7 * 1024 * 1024);
  assert.equal(closed, true);
});

test('large listing photos fail locally when browser compression cannot fit the gateway limit', async () => {
  let closed = false;
  await assert.rejects(prepareListingUploadImage({ size: 3 * 1024 * 1024 }, {
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }),
      toBlob: resolve => resolve({ type: 'image/webp', size: 2.1 * 1024 * 1024 }) }) },
    createImageBitmapImpl: async () => ({ width: 800, height: 600, close: () => { closed = true; } }),
  }), error => error.code === 'image_compression_limit');
  assert.equal(closed, true);
});

test('listing form authenticates first, then uploads a private photo and submits its key to the Russian API', async () => {
  const f = fixture();
  const calls = [], events = [];
  f.document.dispatchEvent = event => events.push(event.type);
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
    if (url === '/api/v1/listings') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(f.form.hidden, true);
  assert.equal(f.form['data-ru-listing-ready'], 'true');
  assert.equal(f.login.hidden, true);
  assert.equal(f.logout.hidden, false);
  let prevented = false;
  await f.listeners.submit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/media/pending', '/api/v1/listings']);
  assert.equal(calls[1].init.credentials, 'same-origin');
  assert.equal(calls[1].init.headers['content-type'], 'image/png');
  assert.equal(JSON.parse(calls[2].init.body).image_key, 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp');
  assert.equal(JSON.parse(calls[2].init.body).price_text, 'Бесплатно');
  assert.equal(f.form.wasReset, true);
  assert.deepEqual(events, ['ru:listing-workflows-ready', 'ru:listing-submitted']);
  assert.match(f.status.textContent, /отправлено/);
});

test('listing form uploads the locally compressed WebP for a photo larger than the gateway limit', async () => {
  const original = { type: 'image/jpeg', size: 3 * 1024 * 1024, name: 'synthetic-large.jpg' };
  const prepared = { type: 'image/webp', size: 1.5 * 1024 * 1024 };
  const f = fixture(original);
  const calls = [];
  await initializeListingSubmission({ ...f, prepareUploadImage: async file => { assert.equal(file, original); return prepared; },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
      if (url === '/api/v1/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
      if (url === '/api/v1/listings') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
      throw new Error(`unexpected route ${url}`);
    } });
  await f.listeners.submit({ preventDefault() {} });
  assert.equal(calls[1].init.body, prepared);
  assert.equal(calls[1].init.headers['content-type'], 'image/webp');
  assert.equal(calls[2].url, '/api/v1/listings');
});

test('rapid duplicate submit events create only one listing while the first request is pending', async () => {
  const f = fixture(null);
  let finishListing;
  let listingWrites = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/listings') {
      listingWrites++;
      return new Promise(resolve => { finishListing = resolve; });
    }
    throw new Error(`unexpected route ${url}`);
  } });

  const first = f.listeners.submit({ preventDefault() {} });
  await Promise.resolve();
  await f.listeners.submit({ preventDefault() {} });
  assert.equal(listingWrites, 1);
  finishListing({ ok: true, json: async () => ({ ok: true, status: 'pending' }) });
  await first;
  assert.equal(f.form.wasReset, true);
});

test('listing can be submitted without its photo after an explicit image quota fallback', async () => {
  const f = fixture();
  const calls = [];
  let confirmation;
  await initializeListingSubmission({ ...f,
    confirmImpl: message => { confirmation = message; return true; },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
      if (url === '/api/v1/media/pending') return { ok: false, status: 429, json: async () => ({ ok: false, error: 'rate_limited' }) };
      if (url === '/api/v1/listings') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
      throw new Error(`unexpected route ${url}`);
    } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(confirmation, /Отправить объявление без фото/);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/media/pending', '/api/v1/listings']);
  const payload = JSON.parse(calls.at(-1).init.body);
  assert.equal(Object.hasOwn(payload, 'image_key'), false);
  assert.equal(f.form.wasReset, true);
  assert.match(f.status.textContent, /отправлено без фото/);
});

test('declined image quota fallback keeps the listing unsent', async () => {
  const f = fixture();
  const calls = [];
  await initializeListingSubmission({ ...f, confirmImpl: () => false, fetchImpl: async (url) => {
    calls.push(url);
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') return { ok: false, status: 429, json: async () => ({ ok: false, error: 'rate_limited' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.deepEqual(calls, ['/api/v1/me', '/api/v1/media/pending']);
  assert.equal(f.form.wasReset, undefined);
  assert.match(f.status.textContent, /Объявление не отправлено/);
});

test('listing form removes an unlinked upload after a failed listing write', async () => {
  const f = fixture();
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const calls = [];
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key: `pending/11111111-1111-4111-8111-111111111111/${id}.webp` } }) };
    if (url === '/api/v1/listings') return { ok: false, status: 400, json: async () => ({ ok: false }) };
    if (url === `/api/v1/media/pending/${id}`) return { ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.equal(calls.at(-1).url, `/api/v1/media/pending/${id}`);
  assert.equal(calls.at(-1).init.method, 'DELETE');
  assert.match(f.status.textContent, /удалено/);
});

test('listing form does not make authenticated calls for a guest and validates image size/type locally', async () => {
  const guest = fixture();
  let requests = 0;
  await initializeListingSubmission({ ...guest, fetchImpl: async () => { requests++; return { ok: false, status: 401 }; } });
  assert.equal(guest.form.hidden, true);
  assert.equal(requests, 1);

  const invalid = fixture({ type: 'image/svg+xml', size: 10 });
  const routes = [];
  await initializeListingSubmission({ ...invalid, fetchImpl: async url => {
    routes.push(url);
    return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
  } });
  await invalid.listeners.submit({ preventDefault() {} });
  assert.deepEqual(routes, ['/api/v1/me']);
  assert.match(invalid.status.textContent, /JPEG, PNG или WebP/);
});

test('authenticated students can submit a school idea through the moderated Russian API', async () => {
  const f = fixture(null);
  const calls = [];
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-a' } }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const ideaForm = section.children[2];
  ideaForm.elements = { idea: { value: 'Открыть школьный книжный обмен' } };
  let prevented = false;
  await ideaForm.listeners.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/ideas']);
  assert.equal(JSON.parse(calls[1].init.body).text, 'Открыть школьный книжный обмен');
  assert.equal(ideaForm.wasReset, true);
  assert.match(ideaForm.children.find(child => child.role === 'status').textContent, /ждёт проверки безопасности/);
});

test('rapid duplicate idea submit events create only one proposal while the first request is pending', async () => {
  const f = fixture(null);
  let finishIdea;
  let ideaWrites = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-a' } }) };
    if (url === '/api/v1/ideas') {
      ideaWrites++;
      return new Promise(resolve => { finishIdea = resolve; });
    }
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const ideaForm = section.children[2];
  ideaForm.elements = { idea: { value: 'Открыть школьный книжный обмен' }, idea_images: { files: [] } };

  const first = ideaForm.listeners.submit({ preventDefault() {} });
  await Promise.resolve();
  await ideaForm.listeners.submit({ preventDefault() {} });
  assert.equal(ideaWrites, 1);
  finishIdea({ ok: true, json: async () => ({ ok: true, status: 'pending' }) });
  await first;
  assert.equal(ideaForm.wasReset, true);
});

test('idea attachments use the bounded private upload route and are sent with the school proposal', async () => {
  const f = fixture(null); const calls = [];
  const original = { type: 'image/png', size: 2 * 1024 * 1024 };
  const prepared = { type: 'image/webp', size: 1000 };
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await initializeListingSubmission({ ...f, prepareUploadImage: async file => {
    assert.equal(file, original); return prepared;
  }, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111', role: 'student' } }) };
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, role: 'student', request: null }) };
    if (url === '/api/v1/ideas/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key } }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true, status: 'pending', image_status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const ideaForm = section.children[2];
  ideaForm.elements = { idea: { value: 'Открыть школьную мастерскую' }, idea_images: { files: [original] } };
  await ideaForm.listeners.submit({ preventDefault() {} });
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/role-requests', '/api/v1/ideas/media/pending', '/api/v1/ideas']);
  assert.equal(calls[2].init.body, prepared);
  assert.equal(calls[2].init.headers['content-type'], 'image/webp');
  const { submission_id, ...payload } = JSON.parse(calls.find(call => call.url === '/api/v1/ideas').init.body);
  assert.match(submission_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(payload, { text: 'Открыть школьную мастерскую', image_keys: [key] });
  assert.match(ideaForm.children.find(child => child.role === 'status').textContent, /закрыты для просмотра до школьной проверки/);
});

test('lost idea response retries the same private photos without deleting them or clearing a new draft', async () => {
  const f = fixture(null), calls = [];
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-a' } }) };
    if (url === '/api/v1/ideas/media/pending') return { ok: true, json: async () => ({ ok: true, image: { key } }) };
    if (url === '/api/v1/ideas') {
      if (calls.filter(call => call.url === url).length === 1) throw Error('lost response');
      return { ok: true, json: async () => ({ ok: true, status: 'pending', image_status: 'pending' }) };
    }
    throw Error('unexpected request');
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const form = section.children[2];
  form.elements = { idea: { value: 'Первая идея' }, idea_images: { files: [{ type: 'image/webp', size: 128 }] } };
  await form.listeners.submit({ preventDefault() {} });
  const retry = form.children.find(child => child.type === 'button');
  assert.equal(retry.hidden, false);
  form.elements.idea.value = 'Новая идея';
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  const posts = calls.filter(call => call.url === '/api/v1/ideas');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].init.body, posts[1].init.body);
  assert.equal(calls.filter(call => call.url === '/api/v1/ideas/media/pending').length, 1);
  assert.equal(calls.some(call => call.init.method === 'DELETE'), false);
  assert.equal(form.elements.idea.value, 'Новая идея');
  assert.notEqual(form.wasReset, true);
});

test('school council can create a dated limited event while students cannot select event category', async () => {
  const organizer = fixture(null);
  organizer.values.category = 'Мероприятия';
  organizer.form.elements.category.value = 'Мероприятия';
  const calls = [];
  await initializeListingSubmission({ ...organizer, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'council-user', role: 'council_member' } }) };
    if (url === '/api/v1/listings') return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true }) };
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, request: null }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const eventOption = organizer.form.elements.category.options.find(option => option.value === 'Мероприятия');
  assert.equal(eventOption.disabled, undefined);
  const fields = organizer.form.children.find(child => child.tagName === 'fieldset');
  assert.ok(fields);
  organizer.form.elements.event_date.value = '2027-04-20';
  organizer.form.elements.event_time.value = '15:30';
  organizer.form.elements.event_type.value = 'limited';
  organizer.form.elements.max_seats.value = '24';
  organizer.form.elements.event_type.listeners.change();
  assert.equal(organizer.form.elements.max_seats.required, true);
  await organizer.listeners.submit({ preventDefault() {} });
  const payload = JSON.parse(calls.find(call => call.url === '/api/v1/listings').init.body);
  assert.deepEqual({ event_date: payload.event_date, event_time: payload.event_time, event_type: payload.event_type, max_seats: payload.max_seats },
    { event_date: '2027-04-20', event_time: '15:30', event_type: 'limited', max_seats: 24 });

  const student = fixture(null);
  await initializeListingSubmission({ ...student, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student', role: 'student' } }) };
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, request: null }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const studentEventOption = student.form.elements.category.options.find(option => option.value === 'Мероприятия');
  assert.equal(studentEventOption.disabled, true);
  assert.equal(student.form.children.some(child => child.tagName === 'fieldset'), false);
});

test('student role request UI refreshes status and never sends a browser-selected school or identity', async () => {
  const f = fixture(null); const calls = []; let submitted = false; let emailVerified = false; let codeSent = false;
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-id', role: 'student' } }) };
    if (url === '/api/v1/role-requests' && init.method === 'POST') { submitted = true; return { ok: true, status: 202, json: async () => ({ ok: true, status: 'pending' }) }; }
    if (url === '/api/v1/role-requests/email-verification' && JSON.parse(init.body).action === 'send') { codeSent = true; return { ok: true, status: 202, json: async () => ({ ok: true, sent: true }) }; }
    if (url === '/api/v1/role-requests/email-verification') { emailVerified = true; return { ok: true, status: 200, json: async () => ({ ok: true, email_verified: true }) }; }
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, email_verified: emailVerified, email_verification_available: true,
      request: submitted ? { status: 'pending' } : null }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Заявка на роль школьного Совета');
  assert.ok(section);
  const form = section.children[2];
  const sendButton = section.children[3];
  await sendButton.listeners.click();
  assert.equal(codeSent, true);
  assert.equal(section.children[4].hidden, false);
  const codeForm = section.children[4];
  const codeInput = codeForm.children[0].children[0]; codeInput.value = '246810';
  await codeForm.listeners.submit({ preventDefault() {} });
  assert.equal(emailVerified, true);
  assert.equal(form.hidden, false);
  const select = form.children[0].children[0]; select.value = 'Участник Ученического совета';
  await form.listeners.submit({ preventDefault() {} });
  const submittedCall = calls.find(call => call.url === '/api/v1/role-requests' && call.init.method === 'POST');
  assert.deepEqual(JSON.parse(submittedCall.init.body), { requested_role: 'Участник Ученического совета' });
  assert.equal(calls.find(call => call.url === '/api/v1/role-requests/email-verification' && JSON.parse(call.init.body).action === 'verify').init.credentials, 'same-origin');
  assert.equal(form.hidden, true);
  assert.match(section.children[1].textContent, /ожидает решения/);
});

test('profile settings update only the visible identity fields through the authenticated self route', async () => {
  const f = fixture(null); const calls = [];
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me' && init.method !== 'PATCH') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-id', role: 'student', first_name: 'Аня', last_name: 'Иванова', class_name: '8А' } }) };
    if (url === '/api/v1/me' && init.method === 'PATCH') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student-id', role: 'student', first_name: 'Анна', last_name: 'Иванова', class_name: '8Б' } }) };
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, request: null }) };
    if (url === '/api/v1/ideas') return { ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Мои данные');
  assert.ok(section);
  const form = section.children[2];
  form.children[0].children[0].value = 'Анна';
  form.children[1].children[0].value = 'Иванова';
  form.children[2].children[0].value = '8Б';
  await form.listeners.submit({ preventDefault() {} });
  const patch = calls.find(call => call.url === '/api/v1/me' && call.init.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch.init.body), { first_name: 'Анна', last_name: 'Иванова', class_name: '8Б' });
  assert.match(section.children[1].textContent, /сохранены/);
});

test('authenticated unprovisioned Yandex users can request a staff profile without receiving an app role', async () => {
  const f = fixture(null);
  const calls = [];
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: false, status: 403, json: async () => ({ ok: false, error: 'profile_unavailable' }) };
    if (url === '/api/v1/profile-requests' && init.method === 'GET') return { ok: true, json: async () => ({ ok: true, request: null, email_verified: true, email_verification_available: true }) };
    if (url === '/api/v1/schools') return { ok: true, json: async () => ({ ok: true, schools: [
      { id: 'lyceum_3', name: 'Лицей № 3' }, { id: 'gymnasium_4', name: 'Гимназия № 4' },
    ] }) };
    if (url === '/api/v1/profile-requests') return { ok: true, status: 202, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.equal(f.login.hidden, true);
  assert.equal(f.logout.hidden, false);
  assert.equal(f.onboarding.hidden, false);
  const form = f.shellChildren[0].children[2];
  const schoolSelect = form.children.find(item => item.textContent === 'Школа').children[0];
  assert.deepEqual(schoolSelect.children.map(option => option.value), ['lyceum_3', 'gymnasium_4']);
  const personType = form.children.find(item => item.children?.[0]?.name === 'person_type').children[0];
  personType.value = 'school_staff'; personType.listeners.change();
  const classLabel = form.children.find(item => item.textContent === 'Класс, например 8А');
  const staffLabel = form.children.find(item => item.textContent === 'Должность в школе');
  assert.equal(classLabel.hidden, true); assert.equal(staffLabel.hidden, false);
  form.elements = { school_id: { value: 'lyceum_3' }, first_name: { value: 'Аня' }, last_name: { value: 'Иванова' },
    person_type: { value: 'school_staff' }, class_name: { value: '' }, staff_position: { value: 'Учитель математики' } };
  await form.listeners.submit({ preventDefault() {} });
  const request = calls.find(call => call.url === '/api/v1/profile-requests' && call.init.method === 'POST');
  assert.deepEqual(JSON.parse(request.init.body), { school_id: 'lyceum_3', first_name: 'Аня', last_name: 'Иванова', person_type: 'school_staff', class_name: '', staff_position: 'Учитель математики' });
  assert.equal(request.init.credentials, 'same-origin');
  assert.match(f.status.textContent, /после одобрения/);
});

test('unprovisioned profile request verifies the Yandex email before submission', async () => {
  const f = fixture(null); const calls = [];
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: false, status: 403, json: async () => ({ ok: false, error: 'profile_unavailable' }) };
    if (url === '/api/v1/profile-requests' && init.method === 'GET') return { ok: true, json: async () => ({ ok: true, request: null, email_verified: false, email_verification_available: true }) };
    if (url === '/api/v1/schools') return { ok: true, json: async () => ({ ok: true, schools: [{ id: 'lyceum_3', name: 'Лицей № 3' }] }) };
    if (url === '/api/v1/profile-requests/email-verification' && JSON.parse(init.body).action === 'send') return { ok: true, status: 202, json: async () => ({ ok: true, sent: true }) };
    if (url === '/api/v1/profile-requests/email-verification' && JSON.parse(init.body).action === 'verify') return { ok: true, status: 200, json: async () => ({ ok: true, email_verified: true }) };
    if (url === '/api/v1/profile-requests' && init.method === 'POST') return { ok: true, status: 202, json: async () => ({ ok: true, status: 'pending' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const form = f.shellChildren[0].children[2];
  form.elements = { school_id: { value: 'lyceum_3' }, first_name: { value: 'Аня' }, last_name: { value: 'Иванова' },
    person_type: { value: 'student' }, class_name: { value: '8А' }, staff_position: { value: '' } };
  form.children.find(item => item.textContent === 'Код подтверждения из письма').children[0].value = '135790';
  await form.listeners.submit({ preventDefault() {} });
  assert.deepEqual(calls.filter(call => call.url === '/api/v1/profile-requests').map(call => call.init.method), ['GET']);
  const verificationLabel = form.children.find(item => item.textContent === 'Код подтверждения из письма');
  assert.equal(verificationLabel.hidden, false);
  assert.match(form.children.find(item => item.role === 'status').textContent, /Код отправлен/);
  await form.listeners.submit({ preventDefault() {} });
  const verification = calls.find(call => call.url === '/api/v1/profile-requests/email-verification' && JSON.parse(call.init.body).action === 'verify');
  assert.equal(JSON.parse(verification.init.body).code, '135790');
  const request = calls.find(call => call.url === '/api/v1/profile-requests' && call.init.method === 'POST');
  assert.ok(request, 'the school request is sent only after the verification endpoint succeeds');
  assert.match(f.status.textContent, /после одобрения/);
});

test('returning applicant sees private request status and can refresh it without resubmitting PII', async () => {
  const f = fixture(null);
  let reads = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: false, status: 403, json: async () => ({ ok: false, error: 'profile_unavailable' }) };
    if (url === '/api/v1/profile-requests') {
      reads++;
      return { ok: true, json: async () => ({ ok: true, request: { status: 'pending', school_id: 'lyceum_3' } }) };
    }
    throw new Error(`unexpected route ${url}`);
  } });
  const section = f.shellChildren[0];
  assert.match(section.children[1].textContent, /уже отправлена/);
  assert.equal(section.children[2].textContent, 'Проверить статус');
  await section.children[2].listeners.click();
  assert.equal(reads, 2);
  assert.match(section.children[1].textContent, /всё ещё ожидает/);
  assert.equal(f.document.getElementById('ruProfileRequestForm'), undefined);
});

test('new applicants can retry unavailable status and school catalog without reloading',async()=>{
  const f=fixture(null);
  let statusReads=0,schoolReads=0;
  await initializeListingSubmission({...f,fetchImpl:async url=>{
    if(url==='/api/v1/me')return {ok:false,status:403,json:async()=>({ok:false,error:'profile_unavailable'})};
    if(url==='/api/v1/profile-requests'){
      if(++statusReads===1)throw Error('offline');
      return {ok:true,json:async()=>({ok:true,request:null,email_verified:false,email_verification_available:true})};
    }
    if(url==='/api/v1/schools'){
      if(++schoolReads===1)return {ok:false,status:503,json:async()=>({ok:false})};
      return {ok:true,json:async()=>({ok:true,schools:[{id:'lyceum_3',name:'Лицей № 3'}]})};
    }
    throw Error('unexpected request');
  }});
  assert.equal(schoolReads,0);
  assert.match(f.shellChildren[0].children[0].textContent,/статус заявки/);
  await f.shellChildren[0].children[1].listeners.click();
  assert.equal(f.shellChildren.length,1);
  assert.match(f.shellChildren[0].children[0].textContent,/список школ/);
  await f.shellChildren[0].children[1].listeners.click();
  assert.equal(f.shellChildren.length,1);
  assert.equal(f.shellChildren[0].children[2].id,'ruProfileRequestForm');
  assert.equal(statusReads,3);assert.equal(schoolReads,2);
  assert.match(f.status.textContent,/Заполните заявку/);
});

test('listing quota failure is explained without losing the draft', async () => {
  const f = fixture(null);
  await initializeListingSubmission({ ...f, fetchImpl: async url => url === '/api/v1/me'
    ? { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) }
    : { ok: false, status: 429, json: async () => ({ ok: false, code: 'rate_limited' }) } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(f.status.textContent, /лимит объявлений/);
  assert.notEqual(f.form.wasReset, true);
});

test('listing quota failure still reports private photo cleanup', async () => {
  const f = fixture();
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') return { ok: true, json: async () => ({ ok: true, image: {
      key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
    if (url === '/api/v1/listings') return { ok: false, status: 429, json: async () => ({ ok: false, code: 'rate_limited' }) };
    return { ok: true };
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(f.status.textContent, /лимит объявлений.*Временное фото удалено/);
});

test('lost listing response retries the same ID and private image without uploading again', async () => {
  const f = fixture();
  const posts = [];
  let uploads = 0, deletes = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') {
      uploads++;
      return { ok: true, json: async () => ({ ok: true, image: {
        key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
    }
    if (url.startsWith('/api/v1/media/pending/')) { deletes++; return { ok: true }; }
    if (url === '/api/v1/listings') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 1) throw Error('response lost after commit');
      return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    throw Error('unexpected request');
  } });
  await f.listeners.submit({ preventDefault() {} });
  assert.match(f.status.textContent, /Повторите предыдущую отправку/);
  assert.notEqual(f.form.wasReset, true);
  await f.listeners.submit({ preventDefault() {} });
  assert.equal(uploads, 1);
  assert.equal(deletes, 0);
  assert.equal(posts.length, 2);
  assert.match(posts[0].submission_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(posts[0], posts[1]);
  assert.equal(f.form.wasReset, true);
});

test('a stalled listing upload retries the same image and upload id', async () => {
  const f = fixture(), uploads = [], submissions = [];
  let prepared = 0;
  await initializeListingSubmission({ ...f, requestTimeoutMs: 10, prepareUploadImage: async file => { prepared++; return file; },
    fetchImpl: async (url, init = {}) => {
      if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
      if (url === '/api/v1/media/pending') {
        uploads.push(init);
        if (uploads.length === 1) return new Promise(() => {});
        return { ok: true, json: async () => ({ ok: true, image: {
          key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
      }
      if (url === '/api/v1/listings') { submissions.push(init); return { ok: true, json: async () => ({ ok: true, status: 'pending' }) }; }
      throw Error('unexpected request');
    } });
  await f.listeners.submit({ preventDefault() {} });
  const retry = f.form.children.find(child => child.textContent === 'Повторить предыдущую отправку');
  assert.equal(uploads[0].signal.aborted, true); assert.equal(retry.hidden, false);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prepared, 1); assert.equal(submissions.length, 1);
  assert.equal(uploads[0].headers['x-upload-id'], uploads[1].headers['x-upload-id']);
  assert.equal(uploads[0].body, uploads[1].body); assert.equal(retry.hidden, true);
});

test('idea retries only the stalled attachment with its original upload id', async () => {
  const f = fixture(null), uploads = [], posts = [];
  await initializeListingSubmission({ ...f, requestTimeoutMs: 10, fetchImpl: async (url, init = {}) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'student', role: 'student' } }) };
    if (url === '/api/v1/role-requests') return { ok: true, json: async () => ({ ok: true, role: 'student' }) };
    if (url === '/api/v1/ideas/media/pending') {
      uploads.push(init);
      if (uploads.length === 2) return new Promise(() => {});
      const id = uploads.length === 1 ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      return { ok: true, json: async () => ({ ok: true, image: { key: `pending/11111111-1111-4111-8111-111111111111/${id}.webp` } }) };
    }
    if (url === '/api/v1/ideas') { posts.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true, status: 'pending' }) }; }
    throw Error('unexpected request');
  } });
  const section = f.shellChildren.find(item => item['aria-label'] === 'Предложить школьную идею');
  const form = section.children[2];
  form.elements = { idea: { value: 'Школьная идея' }, idea_images: { files: [{ type: 'image/png', size: 10 }, { type: 'image/png', size: 20 }] } };
  await form.listeners.submit({ preventDefault() {} });
  const retry = form.children.find(child => child.type === 'button');
  assert.equal(retry.hidden, false); assert.equal(uploads[1].signal.aborted, true);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads.length, 3); assert.equal(posts.length, 1); assert.equal(posts[0].image_keys.length, 2);
  assert.notEqual(uploads[0].headers['x-upload-id'], uploads[1].headers['x-upload-id']);
  assert.equal(uploads[1].headers['x-upload-id'], uploads[2].headers['x-upload-id']);
});

test('editing an unconfirmed draft cannot silently create a second listing', async () => {
  const f = fixture(null);
  let posts = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    posts++;
    throw Error('network unavailable');
  } });
  await f.listeners.submit({ preventDefault() {} });
  f.values.title = 'Другой заголовок';
  await f.listeners.submit({ preventDefault() {} });
  assert.equal(posts, 1);
  assert.match(f.status.textContent, /Новый черновик сохранится/);
});


test('retrying the original listing preserves edits and its private photo after an uncertain response', async () => {
  const f = fixture();
  const posts = [];
  let uploads = 0, deletes = 0;
  await initializeListingSubmission({ ...f, fetchImpl: async (url, init = {}) => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: 'synthetic-user' } }) };
    if (url === '/api/v1/media/pending') {
      uploads++;
      return { ok: true, json: async () => ({ ok: true, image: {
        key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' } }) };
    }
    if (url.startsWith('/api/v1/media/pending/')) { deletes++; return { ok: true }; }
    if (url === '/api/v1/listings') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 1) throw Error('lost response');
      if (posts.length === 2) return { ok: false, status: 429, json: async () => ({ error: 'rate_limited' }) };
      return { ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    throw Error('unexpected request');
  } });
  await f.listeners.submit({ preventDefault() {} });
  f.values.title = 'Новый черновик';
  await f.listeners.submit({ preventDefault() {} });
  const retry = f.form.children.find(child => child.textContent === 'Повторить предыдущую отправку');
  assert.equal(retry.hidden, false);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retry.hidden, false);
  assert.equal(deletes, 0);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retry.hidden, true);
  assert.equal(f.form.wasReset, undefined);
  assert.equal(f.values.title, 'Новый черновик');
  assert.equal(uploads, 1);
  assert.deepEqual(posts, [posts[0], posts[0], posts[0]]);
});
