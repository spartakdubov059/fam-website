import test from 'node:test';
import assert from 'node:assert/strict';
import { winterTime, winterActive, chooseWinterWeather, resolveWinterTime, WINTER_TIME_CHOICES, mountWinterAtmosphere } from '../../web/winter-atmosphere.js';

test('winter artwork follows local hours and the original season cutoff', () => {
  for (const [hour, expected] of [[4, 'night'], [5, 'morning'], [9, 'morning'], [10, 'day'],
    [16, 'day'], [17, 'evening'], [20, 'evening'], [21, 'night']]) {
    assert.equal(winterTime(new Date(2026, 11, 16, hour)), expected);
  }
  assert.equal(winterActive(new Date('2027-01-31T20:59:59.999Z')), true);
  assert.equal(winterActive(new Date('2027-01-31T21:00:00.000Z')), false);
  assert.equal(winterActive(new Date(NaN)), false);
});

test('manual winter time overrides local time and auto resumes the local clock', () => {
  const night = new Date(2026, 11, 16, 23);
  for (const choice of ['morning', 'day', 'evening', 'night']) {
    assert.ok(WINTER_TIME_CHOICES[choice]);
    assert.equal(resolveWinterTime(night, choice), choice);
  }
  assert.equal(resolveWinterTime(night, 'auto'), 'night');
  assert.equal(resolveWinterTime(night, 'unknown'), 'night');
});

test('changing time updates the mounted artwork immediately and stops the auto timer', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T23:00:00Z') });
  const timers = new Map(), frames = new Map(); let serial = 0, removed = false;
  const layer = { dataset: {}, style: { setProperty() {} }, setAttribute() {}, append() {}, remove() { removed = true; }, isConnected: true };
  const canvas = { getContext: () => ({ setTransform() {}, clearRect() {} }) };
  const document = { body: { dataset: { winterMode: 'evening' }, classList: { add() {}, remove() {} }, prepend() {} },
    createElement: tag => tag === 'canvas' ? canvas : layer, addEventListener() {}, removeEventListener() {} };
  const window = { innerWidth: 390, innerHeight: 844, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout(fn) { const id = ++serial; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++serial; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener() {}, removeEventListener() {} };
  const dispose = mountWinterAtmosphere({ document, window });
  dispose.setTimeChoice('morning');
  assert.equal(layer.dataset.time, 'morning');
  assert.equal(document.body.dataset.winterTime, 'morning');
  assert.equal([...timers.values()].filter(fn => fn.name === 'updateTime').length, 0);
  dispose.setTimeChoice('auto');
  assert.equal(layer.dataset.time, winterTime(new Date()));
  assert.equal([...timers.values()].filter(fn => fn.name === 'updateTime').length, 1);
  dispose(); assert.equal(removed, true); assert.equal(timers.size, 0); assert.equal(frames.size, 0);
});

test('seasonal weather varies density and wind without repeating the previous state', () => {
  for (const mode of ['fairytale', 'soviet', 'evening']) {
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
      const state = chooseWinterWeather(mode, 'steady', () => i / 100);
      assert.notEqual(state.name, 'steady');
      assert.ok(state.density >= 0 && state.density <= 1 && state.wind > 0);
      seen.add(state.name);
    }
    assert.ok(seen.has('blizzard') && seen.size >= 5);
  }
  assert.notDeepEqual(chooseWinterWeather('fairytale', '', () => 0), chooseWinterWeather('evening', '', () => 0));
});
