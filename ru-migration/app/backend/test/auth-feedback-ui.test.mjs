import test from 'node:test';
import assert from 'node:assert/strict';
import { showAuthFeedback } from '../../web/auth-feedback.js';

test('failed login explains retry and removes untrusted error values from the URL', () => {
  const status = {}, calls = [];
  const history = { state: { view: 'board' }, replaceState(...args) { calls.push(args); } };
  assert.equal(showAuthFeedback({ document: { getElementById: () => status }, history,
    location: { href: 'http://localhost/?auth_error=%3Cscript%3E&x=1&auth_error=other#board' } }), true);
  assert.match(status.textContent, /Не удалось войти/);
  assert.doesNotMatch(status.textContent, /script|other/);
  assert.deepEqual(calls, [[history.state, '', '/?x=1#board']]);
});

test('ordinary navigation leaves the status and history unchanged', () => {
  assert.equal(showAuthFeedback({ document: { getElementById: () => { throw Error('unexpected'); } },
    history: {}, location: { href: 'http://localhost/#board' } }), false);
});
