import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForLinkForm } from './link-demo.js';

test('cancelling each waiting step clears the form and permits a fresh attempt', async () => {
  class Form extends EventTarget {
    hidden = true;
    resets = 0;
    reset() { this.resets++; }
  }
  const form = new Form(), cancel = new EventTarget();
  cancel.hidden = true;
  const document = { getElementById: id => id === 'cancel' ? cancel : form };
  const first = waitForLinkForm(document, 'source-form', () => 'secret');
  assert.equal(form.hidden, false);
  cancel.dispatchEvent(new Event('click'));
  await assert.rejects(first, /link_cancelled/);
  assert.equal(form.hidden, true);
  assert.equal(cancel.hidden, true);
  assert.equal(form.resets, 1);
  const second = waitForLinkForm(document, 'source-form', () => 'new value');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(await second, 'new value');
  cancel.dispatchEvent(new Event('click'));
  assert.equal(form.resets, 2);
});
