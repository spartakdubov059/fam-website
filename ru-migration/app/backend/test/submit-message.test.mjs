import test from 'node:test';
import assert from 'node:assert/strict';
import { submitMessage } from '../services/submit-message.mjs';

const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', school_id: 'school-a', role: 'student' };
const input = { receiver_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', body: 'Привет, как дела?' };

test('message is not sent or stored while moderation is unavailable', async () => {
  let writes = 0;
  const result = await submitMessage({ actor, input, repository: { createMessage: async () => { writes++; return { id: 'unexpected' }; } } });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'pending');
  assert.equal(writes, 0);
});

test('message without a classifier is saved only to a pending school review queue', async () => {
  let record; let delivered = false;
  const result = await submitMessage({ actor, input, repository: {
    createPendingMessage: async value => { record = value; return { id: 'pending-message' }; },
    createMessage: async () => { delivered = true; return { id: 'unsafe-direct-delivery' }; },
  } });
  assert.deepEqual(result, { ok: true, status: 'pending', id: 'pending-message' });
  assert.deepEqual(record, { sender_id: actor.id, receiver_id: input.receiver_id, school_id: actor.school_id, listing_id: '', body: input.body });
  assert.equal(delivered, false);
});

test('serious local message marker is recorded with a redacted excerpt before pending delivery', async () => {
  const writes = [];
  const safetyKey = 'local-synthetic-safety-key-with-more-than-32-bytes';
  const result = await submitMessage({ actor, input: { receiver_id: input.receiver_id, body: 'Поступали угрозы в адрес ученика.' }, safetyKey,
    repository: {
      recordSafetySignal: async signal => { writes.push(signal); return true; },
      createPendingMessage: async value => { writes.push(value); return { id: 'pending-safety-message' }; },
    } });
  assert.deepEqual(result, { ok: true, status: 'pending', id: 'pending-safety-message' });
  assert.equal(writes[0].category, 'threat_or_intimidation');
  assert.equal(writes[0].severity, 'high');
  assert.equal(Object.hasOwn(writes[0], 'text'), false);
  assert.equal(writes[0].evidenceExcerpt, 'Поступали угрозы в адрес ученика.');
  assert.equal(writes[1].body, 'Поступали угрозы в адрес ученика.');
});

test('targeted harassment and direct insults create medium safety reports and remain pending', async () => {
  const safetyKey = 'local-synthetic-safety-key-with-more-than-32-bytes';
  for (const [body, category] of [
    ['Давайте все будем высмеивать одного ученика в чате.', 'targeted_harassment'],
    ['Напишите ему все неприятные сообщения, чтобы он ушёл из чата.', 'negative_personal_call'],
  ]) {
    const writes = [];
    const result = await submitMessage({ actor, input: { receiver_id: input.receiver_id, body }, safetyKey,
      repository: {
        recordSafetySignal: async signal => { writes.push(signal); return true; },
        createPendingMessage: async value => { writes.push(value); return { id: 'pending-safety-message' }; },
      } });
    assert.deepEqual(result, { ok: true, status: 'pending', id: 'pending-safety-message' });
    assert.equal(writes[0].category, category);
    assert.equal(writes[0].severity, 'medium');
    assert.equal(Object.hasOwn(writes[0], 'text'), false);
    assert.equal(writes[1].body, body);
  }
});

test('serious local marker fails closed when the keyed signal store is unavailable', async () => {
  let queued = false;
  const result = await submitMessage({ actor, input: { receiver_id: input.receiver_id, body: 'Поступали угрозы.' },
    repository: { createPendingMessage: async () => { queued = true; return { id: 'unexpected' }; } } });
  assert.equal(result.code, 'safety_signal_unavailable');
  assert.equal(queued, false);
});

test('only an explicit moderation approval can insert a message', async () => {
  let record;
  const result = await submitMessage({ actor, input, review: async () => ({ action: 'ok' }),
    repository: { createMessage: async value => { record = value; return { id: 'synthetic-message' }; } } });
  assert.deepEqual(record, { sender_id: actor.id, receiver_id: input.receiver_id, school_id: actor.school_id, listing_id: '', body: input.body });
  assert.deepEqual(result, { ok: true, status: 'approved', id: 'synthetic-message' });
});

test('message quota exhaustion returns a rate limit instead of a database failure', async () => {
  const result = await submitMessage({ actor, input, review: async () => ({ action: 'ok' }),
    repository: { createMessage: async () => { throw Object.assign(new Error('limited'), { code: 'rate_limited' }); } } });
  assert.deepEqual(result, { ok: false, code: 'rate_limited' });
});

test('message rejects self-send, malformed recipients and contact details before review', async () => {
  let reviews = 0;
  const options = { actor, review: async () => { reviews++; return { action: 'ok' }; }, repository: { createMessage: async () => ({ id: 'unexpected' }) } };
  assert.equal((await submitMessage({ ...options, input: { ...input, receiver_id: actor.id } })).code, 'invalid_message');
  assert.equal((await submitMessage({ ...options, input: { ...input, receiver_id: 'not-a-uuid' } })).code, 'invalid_message');
  assert.equal((await submitMessage({ ...options, input: { ...input, listing_id: 'not-a-uuid' } })).code, 'invalid_message');
  assert.equal((await submitMessage({ ...options, input: { ...input, body: 'Пиши на test@example.ru' } })).code, 'personal_contact_data');
  assert.equal(reviews, 0);
});

test('message started from a listing preserves its server-validated listing reference', async () => {
  const listing_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let saved;
  const result = await submitMessage({ actor, input: { ...input, listing_id }, review: async () => ({ action: 'ok' }),
    repository: { createMessage: async value => { saved = value; return { id: 'message-id' }; } } });
  assert.equal(result.ok, true);
  assert.equal(saved.listing_id, listing_id);
});

test('message rejects profiles without a school', async () => {
  const result = await submitMessage({ actor: { ...actor, school_id: '' }, input, repository: {} });
  assert.equal(result.code, 'school_required');
});

test('message retries validate and preserve submission identity across review states', async () => {
  const submission_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const records = [];
  const repository = { createPendingMessage: async record => {
    records.push(record);
    return { id: submission_id, status: 'approved' };
  } };
  assert.equal((await submitMessage({ actor, input: { ...input, submission_id: 'invalid' }, repository })).code, 'invalid_message');
  const result = await submitMessage({ actor, input: { ...input, submission_id }, repository });
  assert.deepEqual(result, { ok: true, status: 'approved', id: submission_id });
  assert.equal(records[0].submission_id, submission_id);
  repository.createPendingMessage = async () => ({ ok: false, code: 'submission_conflict' });
  assert.deepEqual(await submitMessage({ actor, input: { ...input, submission_id }, repository }),
    { ok: false, code: 'submission_conflict' });
});
