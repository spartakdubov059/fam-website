import test from 'node:test';
import assert from 'node:assert/strict';
import { announceSessionEnd, listenForSessionEnd } from '../../web/session-change.js';

test('ending a session reloads other tabs once without sharing account data', () => {
  const channels = [], stored = [], events = {};
  class Channel {
    constructor(name) { this.name = name; channels.push(this); }
    postMessage(data) {
      for (const other of channels) if (other !== this && other.name === this.name) other.onmessage?.({ data });
    }
  }
  let firstReloads = 0, secondReloads = 0;
  const first = { BroadcastChannel: Channel, crypto: { randomUUID: () => 'random-marker' },
    localStorage: { setItem: (...args) => stored.push(args) },
    addEventListener() {}, location: { reload() { firstReloads++; } } };
  const second = { BroadcastChannel: Channel, addEventListener: (name, fn) => { events[name] = fn; },
    location: { reload() { secondReloads++; } } };
  listenForSessionEnd(first); listenForSessionEnd(second); listenForSessionEnd(second);
  events.storage({ key: 'unrelated', newValue: 'x' });
  announceSessionEnd(first);
  events.storage({ key: 'famru:session-ended', newValue: 'random-marker' });
  assert.equal(firstReloads, 0);
  assert.equal(secondReloads, 1);
  assert.deepEqual(stored, [['famru:session-ended', 'random-marker']]);
});

test('storage fallback works when BroadcastChannel is unavailable', () => {
  let listener, reloads = 0;
  const view = { addEventListener: (name, fn) => { if (name === 'storage') listener = fn; },
    location: { reload() { reloads++; } } };
  listenForSessionEnd(view);
  listener({ key: 'famru:session-ended', newValue: null });
  listener({ key: 'famru:session-ended', newValue: 'marker' });
  assert.equal(reloads, 1);
});
