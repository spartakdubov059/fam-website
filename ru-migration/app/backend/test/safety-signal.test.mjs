import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalSafetySignal } from '../policies/safety-signal.mjs';
import { submitMessage } from '../services/submit-message.mjs';
import { submitListing } from '../services/submit-listing.mjs';
import { submitIdea } from '../services/submit-idea.mjs';

const key = 'synthetic-test-secret-key-at-least-32-bytes';
const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', school_id: 'school-a' };
const targetId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('serious safety markers produce a keyed digest and retain only a redacted short evidence excerpt', () => {
  const input = { actor, targetId, sourceKind: 'message', sourceOrigin: 'messages', localFlag: 'serious_hate_or_threat',
    text: 'Поступали угрозы. Почта test@example.ru, адрес https://example.test/path?phone=12345678, телефон +7 999 123-45-67', safetyKey: key };
  const signal = buildLocalSafetySignal(input);
  assert.equal(signal.category, 'threat_or_intimidation');
  assert.equal(signal.severity, 'high');
  assert.match(signal.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(signal.actorId, actor.id);
  assert.equal(signal.targetId, targetId);
  assert.equal(Object.hasOwn(signal, 'text'), false);
  assert.equal(signal.evidenceExcerpt, 'Поступали угрозы. Почта [почта скрыта], адрес [ссылка скрыта] телефон [номер скрыт]');
  assert.equal(signal.evidenceExcerpt.includes('test@example.ru'), false);
  assert.equal(signal.evidenceExcerpt.includes('example.test'), false);
  assert.equal(signal.evidenceExcerpt.includes('+7 999'), false);
  assert.equal(buildLocalSafetySignal(input).fingerprint, signal.fingerprint);
  assert.notEqual(buildLocalSafetySignal({ ...input, safetyKey: 'a-different-synthetic-secret-key-32b' }).fingerprint, signal.fingerprint);
  assert.notEqual(buildLocalSafetySignal({ ...input, actor: { ...actor, school_id: 'school-b' } }).fingerprint, signal.fingerprint);
});

test('serious hate markers are categorized and ambiguous markers stay medium severity', () => {
  const base = { actor, sourceKind: 'idea', sourceOrigin: 'ideas', localFlag: 'serious_hate_or_threat', safetyKey: key };
  assert.equal(buildLocalSafetySignal({ ...base, text: 'Дискриминация в классе.' }).category, 'hate_or_discrimination');
  assert.deepEqual(
    { category: buildLocalSafetySignal({ ...base, text: 'Сложная ситуация требует проверки.' }).category,
      severity: buildLocalSafetySignal({ ...base, text: 'Сложная ситуация требует проверки.' }).severity },
    { category: 'unclear_safety_signal', severity: 'medium' },
  );
});

test('non-safety local moderation flags do not create incident reports', () => {
  assert.equal(buildLocalSafetySignal({ actor, sourceKind: 'listing', sourceOrigin: 'listings',
    localFlag: 'controlled_substances', text: 'тест', safetyKey: key }), null);
});

test('sensitive-topic review stores a medium marker and only its bounded redacted excerpt', () => {
  for (const localFlag of ['self_harm_safety_review', 'sexual_safety_review', 'violence_safety_review']) {
    const signal = buildLocalSafetySignal({ actor, sourceKind: 'idea', sourceOrigin: 'ideas',
      localFlag, text: 'Синтетический чувствительный материал.', safetyKey: key });
    assert.equal(signal.category, 'unclear_safety_signal', localFlag);
    assert.equal(signal.severity, 'medium', localFlag);
    assert.equal(Object.hasOwn(signal, 'text'), false);
    assert.equal(signal.evidenceExcerpt, 'Синтетический чувствительный материал.');
  }
});

test('harassment and negative personal calls create medium redacted school incidents', () => {
  for (const [localFlag, category] of [['targeted_harassment', 'targeted_harassment'],
    ['negative_personal_call', 'negative_personal_call']]) {
    const signal = buildLocalSafetySignal({ actor, targetId, sourceKind: 'message', sourceOrigin: 'messages', localFlag,
      text: 'Синтетический текст с контактом test@example.ru', safetyKey: key });
    assert.equal(signal.category, category);
    assert.equal(signal.severity, 'medium');
    assert.equal(Object.hasOwn(signal, 'text'), false);
    assert.equal(signal.evidenceExcerpt, 'Синтетический текст с контактом [почта скрыта]');
  }
});

test('safety evidence excerpt is capped at 260 characters after contact redaction', () => {
  const signal = buildLocalSafetySignal({ actor, sourceKind: 'idea', sourceOrigin: 'ideas',
    localFlag: 'serious_hate_or_threat', text: 'угрозы ' + 'т'.repeat(500), safetyKey: key });
  assert.equal(signal.evidenceExcerpt.length, 260);
  assert.equal(signal.evidenceExcerpt.includes('угрозы'), true);
});

test('safety incident recording requires a long key and valid same-school identities', () => {
  const base = { actor, sourceKind: 'message', sourceOrigin: 'messages', localFlag: 'serious_hate_or_threat', text: 'угроза' };
  assert.throws(() => buildLocalSafetySignal({ ...base, safetyKey: 'too-short' }), TypeError);
  assert.throws(() => buildLocalSafetySignal({ ...base, safetyKey: key, targetId: 'external-subject' }), TypeError);
});

test('all submission routes stop with a rate limit when the safety quota is exhausted', async () => {
  let submissions = 0;
  const unexpected = async () => { submissions++; return { id: 'unexpected' }; };
  const repository = {
    async recordSafetySignal() { throw Object.assign(new Error('limited'), { code: 'rate_limited' }); },
    createMessage: unexpected, createPendingMessage: unexpected, createListing: unexpected, createIdea: unexpected,
  };
  const common = { actor, repository, safetyKey: key };
  const results = await Promise.all([
    submitMessage({ ...common, input: { receiver_id: targetId, body: 'Поступали угрозы.' } }),
    submitListing({ ...common, input: { title: 'Поступали угрозы', description: 'Проверка', category: 'Учёба' } }),
    submitIdea({ ...common, input: { text: 'Поступали угрозы.' } }),
  ]);
  assert.ok(results.every(result => result.ok === false && result.code === 'rate_limited'));
  assert.equal(submissions, 0);
});
