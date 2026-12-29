import test from 'node:test';
import assert from 'node:assert/strict';
import { winterTime, winterActive, chooseWinterWeather, resolveWinterTime, WINTER_TIME_CHOICES, mountWinterAtmosphere, resolveWinterSceneEffect, winterParticleBudget, adaptWinterLoad } from '../../web/winter-atmosphere.js';

test('winter animation reduces compositor load and recovers within the device budget', () => {
  assert.equal(winterParticleBudget(390, 844, true), 36);
  assert.equal(winterParticleBudget(390, 844), 42);
  assert.equal(winterParticleBudget(1920, 1080), 84);
  let state = { base: 48, limit: 48, debt: 0, rimOnly: false, recoveredAt: 0, slow: 0, stableSince: 0 };
  for (let t = 130; t <= 390; t += 130) state = adaptWinterLoad(state, 130, 1000 / 24, t);
  assert.equal(state.rimOnly, true);
  assert.ok(state.limit < 48);
  for (let t = 340; t <= 17000; t += 40) state = adaptWinterLoad(state, 40, 1000 / 24, t);
  assert.equal(state.rimOnly, false);
  assert.ok(state.limit > 39 && state.limit <= state.base);
});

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
  const timers = new Map(), frames = new Map(), listeners = new Map(); let serial = 0, removed = false;
  const layer = { dataset: {}, style: { setProperty() {} }, setAttribute() {}, append() {}, remove() { removed = true; }, isConnected: true };
  const canvas = { getContext: () => ({ setTransform() {}, clearRect() {} }) };
  const document = { body: { dataset: { winterMode: 'evening' }, classList: { add() {}, remove() {} }, prepend() {} },
    createElement: tag => tag === 'canvas' ? canvas : layer,
    addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener(name) { listeners.delete(name); } };
  const window = { innerWidth: 390, innerHeight: 844, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout(fn) { const id = ++serial; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++serial; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener() {}, removeEventListener() {} };
  const dispose = mountWinterAtmosphere({ document, window });
  const sceneEvent = listeners.get('famru:winter-world-event');
  sceneEvent({ detail: { name: 'snow-gust' } });
  assert.equal(layer.dataset.event, 'snow-gust');
  sceneEvent({ detail: { name: null } });
  assert.equal(layer.dataset.event, undefined);
  dispose.setTimeChoice('morning');
  assert.equal(layer.dataset.time, 'morning');
  assert.equal(document.body.dataset.winterTime, 'morning');
  assert.equal([...timers.values()].filter(fn => fn.name === 'updateTime').length, 0);
  dispose.setTimeChoice('auto');
  assert.equal(layer.dataset.time, winterTime(new Date()));
  assert.equal([...timers.values()].filter(fn => fn.name === 'updateTime').length, 1);
  dispose(); assert.equal(listeners.has('famru:winter-world-event'), false); assert.equal(removed, true); assert.equal(timers.size, 0); assert.equal(frames.size, 0);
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

test('scene effects use bounded wind and return to normal weather when cleared', () => {
  assert.deepEqual(resolveWinterSceneEffect('snow-gust', 'evening', () => 0), { name: 'snow-gust', wind: -30, density: .64 });
  assert.deepEqual(resolveWinterSceneEffect('snow-gust', 'soviet', () => .5), { name: 'snow-gust', wind: 39, density: .82 });
  assert.deepEqual(resolveWinterSceneEffect('moon-cloud', 'fairytale'), { name: 'moon-cloud', wind: null, density: null });
  assert.equal(resolveWinterSceneEffect(null, 'fairytale'), null);
  assert.equal(resolveWinterSceneEffect('unknown', 'fairytale'), null);
});
