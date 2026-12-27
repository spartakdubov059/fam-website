import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Run against a fresh disposable loopback staging server. This test consumes daily quotas.
import assert from 'node:assert/strict';
import sharp from 'sharp';
async function request(path, { cookie, method = 'GET', body, type, withOrigin = true } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (withOrigin && method !== 'GET') headers.origin = origin;
  if (type) headers['content-type'] = type;
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : type ? body : JSON.stringify(body), redirect: 'manual' });
  const data = await response.text();
  let parsed; try { parsed = JSON.parse(data); } catch { parsed = data; }
  return { status: response.status, headers: response.headers, body: parsed };
}
async function login(account) {
  const result = await request('/local-session', { method: 'POST', type: 'application/x-www-form-urlencoded', body: `account=${account}` });
  assert.equal(result.status, 303);
  return result.headers.get('set-cookie').split(';')[0];
}
assert.equal((await request('/')).status, 200);
assert.equal((await request('/api/v1/me')).status, 401);
assert.equal((await request('/local-session', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'account=admin', withOrigin: false })).status, 403);
const seededStudent = await login('student'), admin = await login('admin');
const tools=await request('/local-tools');
const profileForm=[...tools.body.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)]
  .map(match=>match[0]).find(form=>form.includes('Открыть профиль и проверку фото'));
assert.ok(profileForm?.includes('name="account" value="admin"'));
assert.ok(profileForm.includes('name="return_to" value="/#profile"'));
const profileEntry=await request('/local-session',{method:'POST',type:'application/x-www-form-urlencoded',
  body:'account=admin&return_to=%2F%23profile'});
assert.equal(profileEntry.status,303);
assert.equal(profileEntry.headers.get('location'),'/'+'#profile');

assert.equal((await request('/api/v1/me', { cookie: seededStudent })).status, 200);
// Create two independent local identities and approve both through the real API.
async function createDemoIdentity() {
  const page = await request('/local-identities', { method: 'POST' });
  assert.equal(page.status, 303);
  const selector = await request(page.headers.get('location'));
  const subjects = [...selector.body.matchAll(/name="account" value="(demo-[a-f0-9]{32})"/g)];
  assert.ok(subjects.length);
  return { subject: subjects.at(-1)[1], cookie: await login(subjects.at(-1)[1]) };
}
assert.equal((await request('/local-identities', { method: 'POST', withOrigin: false })).status, 403);
const firstDemo = await createDemoIdentity(), secondDemo = await createDemoIdentity();
assert.notEqual(firstDemo.subject, secondDemo.subject);
assert.equal((await request('/local-session', { method:'POST', type:'application/x-www-form-urlencoded',
  body:'account=demo-00000000000000000000000000000000' })).status, 400);
const verificationPath = '/api/v1/profile-requests/email-verification';
for (const [demo, name] of [[firstDemo, 'Первый'], [secondDemo, 'Второй']]) {
  assert.equal((await request('/api/v1/me', { cookie: demo.cookie })).status, 403);
  assert.equal((await request(verificationPath, { cookie: demo.cookie, method: 'POST', body: { action: 'send' } })).status, 202);
  const mail = await request('/local-mail', { cookie: demo.cookie });
  const code = /\d{6}/.exec(mail.body)?.[0]; assert.ok(code);
  assert.equal((await request(verificationPath, { cookie: demo.cookie, method: 'POST', body: { action: 'verify', code } })).status, 200);
  const submitted = await request('/api/v1/profile-requests', { cookie: demo.cookie, method: 'POST',
    body: { school_id: 'synthetic-staging-school', first_name: name, last_name: 'Тест', class_name: '8А' } });
  assert.equal(submitted.status, 202);
  assert.equal((await request('/api/v1/profile-requests/' + submitted.body.request_id, {
    cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
}
const firstProfile = await request('/api/v1/me', { cookie: firstDemo.cookie });
const secondProfile = await request('/api/v1/me', { cookie: secondDemo.cookie });
// Seeded accounts may already have exhausted their submission quotas.
// Use the freshly approved identities for all mutating scenarios.
const student=firstDemo.cookie, second=secondDemo.cookie;
const studentId=firstProfile.body.profile.id, secondId=secondProfile.body.profile.id;
assert.equal(firstProfile.status, 200); assert.equal(secondProfile.status, 200);
assert.notEqual(firstProfile.body.profile.id, secondProfile.body.profile.id);
assert.equal(firstProfile.body.profile.first_name, 'Первый');
assert.equal(secondProfile.body.profile.first_name, 'Второй');
assert.equal((await request('/api/v1/profile-requests/review', { cookie: firstDemo.cookie })).status, 403);
// Exercise the real OAuth handler, PKCE exchange and revocable YDB session.
async function oauthLogin(account) {
  const start = await request('/local-oauth/start');
  assert.equal(start.status, 302);
  const authorization = new URL(start.headers.get('location'), origin);
  assert.equal(authorization.pathname, '/local-oauth/authorize');
  assert.equal((await request(authorization.pathname + authorization.search)).status, 200);
  const stateCookie = start.headers.get('set-cookie').split(';')[0];
  const fields = new URLSearchParams({ state: authorization.searchParams.get('state'),
    code_challenge: authorization.searchParams.get('code_challenge'), account });
  const consent = await request('/local-oauth/authorize', { method:'POST',
    type:'application/x-www-form-urlencoded', body:fields.toString() });
  assert.equal(consent.status, 303);
  const callback = new URL(consent.headers.get('location'), origin);
  const result = await request(callback.pathname + callback.search, { cookie:stateCookie });
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), '/');
  const session = result.headers.getSetCookie().find(value => value.startsWith('fam_ru_session='));
  assert.ok(session?.includes('HttpOnly'));
  const replay = await request(callback.pathname + callback.search, { cookie:stateCookie });
  assert.match(replay.headers.get('location'), /auth_error/);
  return session.split(';')[0];
}
const oauthStudent = await oauthLogin('student');
assert.equal((await request('/api/v1/me', { cookie:oauthStudent })).body.profile.role, 'student');
assert.equal((await request('/api/v1/profile-requests/review', { cookie:oauthStudent })).status, 403);
assert.equal((await request('/auth/yandex/logout', { cookie:oauthStudent, method:'POST', withOrigin:false })).status, 403);
assert.equal((await request('/auth/yandex/logout', { cookie:oauthStudent, method:'POST' })).status, 204);
assert.equal((await request('/api/v1/me', { cookie:oauthStudent })).status, 401);
const oauthAdmin = await oauthLogin('admin');
assert.equal((await request('/api/v1/me', { cookie:oauthAdmin })).body.profile.role, 'school_admin');
const switched = await request('/local-session', { cookie:oauthAdmin, method:'POST',
  type:'application/x-www-form-urlencoded', body:'account=student' });
assert.equal(switched.status, 303);
assert.equal((await request('/api/v1/me', { cookie:oauthAdmin })).status, 401, 'switching accounts revokes the old OAuth session');
const oauthAdminForReview = await oauthLogin('admin');
const oauthNew = await oauthLogin('newcomer');
assert.equal((await request('/api/v1/me', { cookie:oauthNew })).status, 403);
const oauthVerification = '/api/v1/profile-requests/email-verification';
assert.equal((await request(oauthVerification, { cookie:oauthNew, method:'POST', body:{action:'send'} })).status, 202);
const oauthMail = await request('/local-mail', { cookie:oauthNew });
const oauthCode = /\d{6}/.exec(oauthMail.body)?.[0]; assert.ok(oauthCode);
assert.equal((await request(oauthVerification, { cookie:oauthNew, method:'POST', body:{action:'verify',code:oauthCode} })).status, 200);
const oauthRequest = await request('/api/v1/profile-requests', { cookie:oauthNew, method:'POST',
  body:{school_id:'synthetic-staging-school',first_name:'Новый',last_name:'Тест',class_name:'8А'} });
assert.equal(oauthRequest.status, 202);
assert.equal((await request('/api/v1/profile-requests/' + oauthRequest.body.request_id, {
  cookie:oauthAdminForReview, method:'PATCH', body:{decision:'approve'} })).status, 200);
const oauthProfile = await request('/api/v1/me', { cookie:oauthNew });
assert.equal(oauthProfile.status, 200); assert.equal(oauthProfile.body.profile.role, 'student');
const newcomer = (await createDemoIdentity()).cookie;
assert.equal((await request(verificationPath, { cookie: newcomer, method: 'POST', body: { action: 'send' } })).status, 202);
const mailbox = await request('/local-mail', { cookie: newcomer });
assert.equal(mailbox.status, 200);
const code = /\d{6}/.exec(mailbox.body)?.[0];
assert.ok(code);
assert.equal((await request(verificationPath, { cookie: newcomer, method: 'POST', body: { action: 'verify', code } })).status, 200);
const profile = await request('/api/v1/profile-requests', { cookie: newcomer, method: 'POST', body: { school_id: 'synthetic-staging-school', first_name: 'Тест', last_name: 'Новый', class_name: '8А' } });
assert.equal(profile.status, 202, JSON.stringify(profile.body));
assert.equal((await request('/api/v1/profile-requests/review', { cookie: student })).status, 403);
assert.equal((await request('/api/v1/profile-requests/review', { cookie: admin })).status, 200);
assert.equal((await request(`/api/v1/profile-requests/${profile.body.request_id}`, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
assert.equal((await request('/api/v1/me', { cookie: newcomer })).status, 200);
const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#88aaff' } }).png().toBuffer();
const upload = await request('/api/v1/media/pending', { cookie: student, method: 'POST', type: 'image/png', body: image });
assert.equal(upload.status, 201, JSON.stringify(upload.body));
const listing = await request('/api/v1/listings', { cookie: student, method: 'POST', body: { title: 'Тестовый учебник', description: 'Синтетическое объявление для стенда', category: 'Учёба', image_key: upload.body.key } });
assert.equal(listing.status, 201, JSON.stringify(listing.body));
const reviewPath = `/api/v1/listings/${listing.body.id}/moderation`;
assert.equal((await request(reviewPath, { cookie: student, method: 'PATCH', body: { decision: 'approve' } })).status, 403);
assert.equal((await request(reviewPath, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
const feed = await request('/api/v1/listings', { cookie: second });
assert.equal(feed.status, 200);
assert.ok(feed.body.listings.some(item => item.id === listing.body.id));
assert.equal((await request(`/api/v1/listings/${listing.body.id}/favorite`, { cookie: second, method: 'PUT' })).status, 200);
const message = await request('/api/v1/messages', { cookie: student, method: 'POST', body: { receiver_id: secondId, body: 'Здравствуйте, учебник свободен?' } });
assert.equal(message.status, 201, JSON.stringify(message.body));
if (message.body.status === 'pending') {
  const pending = await request('/api/v1/messages/moderation', { cookie: admin });
  assert.equal(pending.status, 200);
  assert.ok(pending.body.messages.some(item => item.id === message.body.id));
  assert.equal((await request('/api/v1/messages/moderation', { cookie: second })).status, 403);
  assert.equal((await request(`/api/v1/messages/moderation/${message.body.id}`, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
} else assert.equal(message.body.status, 'approved');
const inbox = await request('/api/v1/messages', { cookie: second });
assert.equal(inbox.status, 200);
assert.ok(inbox.body.messages.some(item => item.id === message.body.id));
assert.ok(!(await request('/api/v1/messages', { cookie: admin })).body.messages.some(item => item.id === message.body.id));
const receivedNotices = await request('/api/v1/notifications/messages', { cookie: second });
assert.equal(receivedNotices.status, 200);
assert.ok(receivedNotices.body.messages.some(item => item.id === message.body.id));
const sentNotices = await request('/api/v1/notifications/messages', { cookie: student });
assert.equal(sentNotices.status, 200);
assert.ok(!sentNotices.body.messages.some(item => item.id === message.body.id));
assert.equal((await request('/api/v1/notifications/messages')).status, 401);
const idea = await request('/api/v1/ideas', { cookie: student, method: 'POST', body: { text: 'Добавить полку для обмена учебниками', image_keys: [] } });
assert.equal(idea.status, 201, JSON.stringify(idea.body));
const ownIdeas = await request('/api/v1/me/ideas', { cookie: student });
assert.equal(ownIdeas.status, 200);
assert.ok(ownIdeas.body.ideas.some(item => item.id === idea.body.id));
const council = await login('council');
assert.equal((await request('/api/v1/school/ideas', { cookie: student })).status, 403);
const ideaReview = '/api/v1/school/ideas/' + idea.body.id + '/moderation';
const adminIdeas = await request('/api/v1/school/ideas', { cookie: admin });
assert.equal(adminIdeas.status, 200);
const reviewIdea = adminIdeas.body.ideas.find(item => item.id === idea.body.id);
assert.ok(reviewIdea);
if (reviewIdea.ai_status === 'pending') {
  assert.equal((await request(ideaReview, { cookie: council, method: 'PATCH', body: { decision: 'approve' } })).status, 403);
  const approved = await request(ideaReview, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
}
const councilWorkflow = await request('/api/v1/school/ideas/workflow', { cookie: council });
assert.equal(councilWorkflow.status, 200);
assert.ok(councilWorkflow.body.ideas.some(item => item.id === idea.body.id));
const workflowPath = '/api/v1/school/ideas/workflow/' + idea.body.id + '/status';
assert.equal((await request(workflowPath, { cookie: student, method: 'PATCH', body: { status: 'in_progress' } })).status, 403);
assert.equal((await request(workflowPath, { cookie: council, method: 'PATCH', body: { status: 'in_progress' } })).status, 200);
assert.equal((await request(workflowPath, { cookie: council, method: 'PATCH', body: { status: 'done' } })).status, 200);
const completedFolder = await request('/api/v1/school/ideas/workflow?status=done', { cookie: council });
assert.equal(completedFolder.status, 200);
assert.ok(completedFolder.body.ideas.some(item => item.id === idea.body.id));
assert.ok(completedFolder.body.ideas.every(item => item.admin_status === 'done'));
assert.equal((await request('/api/v1/school/ideas/workflow?status=done', { cookie: student })).status, 403);
assert.equal((await request('/api/v1/school/ideas/workflow?status=unknown', { cookie: council })).status, 400);

assert.equal((await request('/api/v1/pulse/polls', { cookie: student, method: 'POST', body: { question: 'Что читаем?', options: ['Сказки', 'Фантастика'] } })).status, 403);
const poll = await request('/api/v1/pulse/polls', { cookie: admin, method: 'POST', body: { question: 'Что читаем?', options: ['Сказки', 'Фантастика'] } });
assert.equal(poll.status, 201, JSON.stringify(poll.body));
const votePath = `/api/v1/pulse/polls/${poll.body.id}/votes`;
assert.equal((await request(votePath, { cookie: student, method: 'POST', body: { choice_index: 1 } })).status, 201);
assert.equal((await request(votePath, { cookie: student, method: 'POST', body: { choice_index: 0 } })).status, 409);
const pulse = await request('/api/v1/pulse', { cookie: student });
assert.equal(pulse.status, 200);
assert.ok(pulse.body.polls.some(item => item.id === poll.body.id));
const announcement = await request('/api/v1/pulse/announcements', { cookie: admin, method: 'POST', body: { title: 'Встреча читателей', body: 'Обсуждаем книги в библиотеке', kind: 'news' } });
assert.equal(announcement.status, 201, JSON.stringify(announcement.body));
const event = await request('/api/v1/listings', { cookie: admin, method: 'POST', body: {
  title: 'Встреча в библиотеке', description: 'Обсудим прочитанные книги', category: 'Мероприятия',
  event_type: 'limited', max_seats: 1, event_date: '2099-12-01', event_time: '15:00',
} });
assert.equal(event.status, 201, JSON.stringify(event.body));
assert.equal((await request(`/api/v1/listings/${event.body.id}/moderation`, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
const registrationPath = `/api/v1/listings/${event.body.id}/registrations`;
assert.equal((await request(registrationPath, { cookie: student, method: 'POST' })).status, 201);
assert.equal((await request(registrationPath, { cookie: second, method: 'POST' })).status, 409);
const registrations = await request('/api/v1/event-registrations', { cookie: student });
assert.equal(registrations.status, 200);
assert.ok(registrations.body.registrations.some(item => item.event_id === event.body.id));
const applicants = await request(registrationPath, { cookie: admin });
assert.equal(applicants.status, 200, JSON.stringify(applicants.body));
assert.ok(applicants.body.applicants.some(item => item.user_id === studentId));
const privateApplicants = await request(registrationPath, { cookie: second });
assert.equal(privateApplicants.status, 200);
assert.deepEqual(privateApplicants.body.applicants, []);
assert.equal((await request(registrationPath + '/me', { cookie: student, method: 'DELETE' })).status, 200);
assert.equal((await request(registrationPath, { cookie: second, method: 'POST' })).status, 201);
const requestEvent = await request('/api/v1/listings', { cookie: admin, method: 'POST', body: {
  title: 'Встреча по заявкам', description: 'Синтетическая встреча по заявкам', category: 'Мероприятия',
  event_type: 'request', max_seats: 0, event_date: '2099-12-02', event_time: '15:00',
} });
assert.equal(requestEvent.status, 201, JSON.stringify(requestEvent.body));
assert.equal((await request(`/api/v1/listings/${requestEvent.body.id}/moderation`, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } })).status, 200);
const requestPath = `/api/v1/listings/${requestEvent.body.id}/registrations`;
const application = await request(requestPath, { cookie: student, method: 'POST' });
assert.equal(application.status, 201, JSON.stringify(application.body));
assert.equal(application.body.registration.status, 'pending');
const reviewApplication = requestPath + '/' + studentId;
assert.equal((await request(reviewApplication, { cookie: second, method: 'PATCH', body: { decision: 'approve' } })).status, 404);
const approvedApplication = await request(reviewApplication, { cookie: admin, method: 'PATCH', body: { decision: 'approve' } });
assert.equal(approvedApplication.status, 200, JSON.stringify(approvedApplication.body));
assert.equal(approvedApplication.body.status, 'confirmed');

const notifications = await request('/api/v1/notifications/listings', { cookie: second });
assert.equal(notifications.status, 200);
assert.ok(notifications.body.listings.some(item => item.id === listing.body.id));
assert.ok(notifications.body.listings.every(item => !Object.hasOwn(item, 'user_id') && !Object.hasOwn(item, 'school_id')));
const readKeys = ['school-listing:' + listing.body.id, 'release:synthetic'];
assert.equal((await request('/api/v1/notification-reads', { cookie: second, method: 'POST', body: { expected_account_id: secondId, notification_keys: readKeys } })).status, 200);
const readState = await request('/api/v1/notification-reads', { cookie: second });
assert.deepEqual(new Set(readState.body.notification_keys), new Set(readKeys));
const otherReadState = await request('/api/v1/notification-reads', { cookie: student });
assert.deepEqual(otherReadState.body.notification_keys, []);
assert.equal((await request('/api/v1/notification-reads', { method: 'POST', body: { notification_keys: readKeys } })).status, 401);
assert.equal((await request('/api/v1/school/admin/overview', { cookie: student })).status, 403);
assert.equal((await request('/api/v1/school/admin/overview', { cookie: admin })).status, 200);
assert.equal((await request('/auth/yandex/logout', { cookie: student, method: 'POST' })).status, 200);
assert.equal((await request('/api/v1/me', { cookie: student })).status, 401);
console.log('LOCAL_STAGING_SMOKE_PASS: synthetic sessions, media, listings, moderation, favorites, messages, ideas, polls, events, notifications, admin permissions and logout');
