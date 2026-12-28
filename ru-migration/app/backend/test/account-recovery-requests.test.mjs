import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountRecoveryRequests } from '../services/account-recovery-requests.mjs';

test('recovery intake requires a fresh confirmed session and never links accounts', async () => {
  const rows = new Map(), queries = [];
  const sql = { async begin(fn) {
    const tx = async (parts, ...values) => {
      const statement = parts.join('?'); queries.push(statement);
      if (statement.includes('SELECT')) return [rows.has(values[0]) ? [rows.get(values[0])] : []];
      if (statement.includes('UPSERT')) { rows.set(values[0], { ticket_id: values[1], status: 'pending' }); return [[]]; }
      throw Error('unexpected query');
    };
    return fn(tx);
  } };
  let identity = { issuer: 'https://login.yandex.ru', subject: '12345' }, confirmed = 990;
  const handle = createAccountRecoveryRequests({ sql, authenticate: async () => identity,
    stepUpCookie: { read: () => confirmed }, origin: 'https://example.invalid',
    key: 'synthetic-key-'.repeat(4), now: () => 1000000 });
  const request = (method, origin = 'https://example.invalid') => ({ method, headers: { origin } });
  assert.equal((await handle(request('POST', 'https://other.invalid'))).status, 403);
  confirmed = 1; assert.equal((await handle(request('POST'))).status, 401); confirmed = 990;
  assert.equal((await handle(request('GET'))).body.ticket, null);
  const first = await handle(request('POST'));
  assert.match(first.body.ticket, /^[0-9a-f-]{36}$/);
  assert.equal((await handle(request('POST'))).body.ticket, first.body.ticket);
  identity = { ...identity, subject: '67890' };
  assert.equal((await handle(request('GET'))).body.ticket, null);
  assert.equal(rows.size, 1);
  assert.ok(queries.every(q => /fam_account_recovery_requests/.test(q)));
});
