import test from 'node:test';
import assert from 'node:assert/strict';
import { submitListing } from '../services/submit-listing.mjs';
const actor = { id: 'synthetic-user', school_id: 'school-1', role: 'student' };
const input = { title: 'Книга', description: 'Учебник математики', category: 'Учёба', user_id: 'attacker' };
const approve = async () => ({ action: 'ok' });
test('requires authentication; unavailable review persists content as pending', async () => {
  let writes = 0;
  const repository = { createListing: async () => { writes++; return { id: '1' }; } };
  assert.equal((await submitListing({ input, repository, review: approve })).code, 'unauthenticated');
  assert.equal((await submitListing({ actor, input, repository })).status, 'pending');
  assert.equal((await submitListing({ actor, input: { ...input, description: 'Пишите learner@example.ru' }, repository, review: approve })).code, 'personal_contact_data');
  assert.equal(writes, 1);
});
test('uses authenticated actor identity and never marks a listing active', async () => {
  let record;
  const repository = { createListing: async (r) => { record = r; return { id: 'new-id' }; } };
  assert.deepEqual(await submitListing({ actor, input, repository, review: approve }), { ok: true, status: 'pending', id: 'new-id' });
  assert.equal(record.user_id, actor.id);
  assert.equal(record.status, 'pending');
});
test('rejects image input and fails closed when storage fails', async () => {
  assert.equal((await submitListing({ actor, input: { ...input, image_url: 'https://example.com/x' }, review: approve })).code, 'invalid_listing');
  assert.equal((await submitListing({ actor, input: { ...input, image_key: 'pending/someone-elses-photo.webp' }, review: approve })).code, 'invalid_listing');
  const photoActor = { ...actor, id: '11111111-1111-4111-8111-111111111111' };
  let photoRecord;
  const photoInput = { ...input, image_key: 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp' };
  await submitListing({ actor: photoActor, input: photoInput, review: approve, repository: { createListing: async value => { photoRecord = value; return { id: 'photo-listing' }; } } });
  assert.equal(photoRecord.image_key, photoInput.image_key);
  assert.equal(photoRecord.photo_status, 'pending');
  assert.equal((await submitListing({ actor, input, review: approve, repository: { createListing: async () => { throw Error('offline'); } } })).code, 'database_unavailable');
});

test('school and event privileges come from the server profile', async () => {
  const repository = { createListing: async () => ({ id: 'x' }) };
  assert.equal((await submitListing({ actor: { id: actor.id }, input, repository, review: approve })).code, 'school_required');
  assert.equal((await submitListing({ actor, input: { ...input, category: 'Мероприятия', role: 'school_admin' }, repository, review: approve })).code, 'forbidden');
});
test('price participates in privacy checks and is preserved', async () => {
  let record; const repository = { createListing: async (r) => { record = r; return { id: 'x' }; } };
  assert.equal((await submitListing({ actor, input: { ...input, price_text: 'learner@example.ru' }, repository, review: approve })).code, 'personal_contact_data');
  await submitListing({ actor, input: { ...input, price_text: '100 ₽' }, repository, review: approve });
  assert.equal(record.price_text, '100 ₽'); assert.equal(record.school_id, actor.school_id);
});

test('surfaces persistent submission quotas as a rate limit instead of a database failure', async () => {
  const result = await submitListing({ actor, input, review: approve,
    repository: { createListing: async () => ({ ok: false, code: 'rate_limited' }) } });
  assert.deepEqual(result, { ok: false, code: 'rate_limited' });
});

test('listing replay IDs are validated and conflicts are returned without creating a listing', async () => {
  let calls = 0, received;
  const repository = { async createListing(record) { calls++; received = record; return { ok: false, code: 'submission_conflict' }; } };
  assert.equal((await submitListing({ actor, input: { ...input, submission_id: '../other' }, repository, review: approve })).code, 'invalid_listing');
  assert.equal(calls, 0);
  const submission_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal((await submitListing({ actor, input: { ...input, submission_id }, repository, review: approve })).code, 'submission_conflict');
  assert.equal(received.submission_id, submission_id);
  assert.equal(received.user_id, actor.id);
});

test('event dates and times must exist on the calendar', async () => {
  const eventActor = { ...actor, role: 'school_admin' };
  const event = { ...input, category: 'Мероприятия' };
  const repository = { createListing: async () => ({ id: 'event' }) };
  for (const fields of [
    { event_date: '2027-02-29' }, { event_date: '2028-04-31' }, { event_date: '2028-13-01' },
    { event_time: '24:00' }, { event_time: '12:60' }, { event_date: 123 },
  ]) assert.equal((await submitListing({ actor: eventActor, input: { ...event, ...fields }, repository, review: approve })).code, 'invalid_listing');
  assert.equal((await submitListing({ actor: eventActor, input: { ...event, event_date: '2028-02-29', event_time: '23:59' }, repository, review: approve })).ok, true);
});

test('limited events require an integer seat count, without coercion', async () => {
  const eventActor = { ...actor, role: 'school_admin' };
  const event = { ...input, category: 'Мероприятия', event_type: 'limited' };
  const repository = { createListing: async () => ({ id: 'event' }) };
  for (const max_seats of [null, '1', [1], true, 0, 501, 1.5])
    assert.equal((await submitListing({ actor: eventActor, input: { ...event, max_seats }, repository, review: approve })).code, 'invalid_listing');
  assert.equal((await submitListing({ actor: eventActor, input: { ...event, max_seats: 500 }, repository, review: approve })).ok, true);
});
