import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createAccountRecoveryRequests } from '../app/backend/services/account-recovery-requests.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT ?? 'grpc://127.0.0.1:2136/local';
if (!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))
  throw Error('Disposable loopback YDB required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const key = randomBytes(32).toString('hex'), issuer = 'https://login.yandex.ru';
let subject = BigInt('90000000000000000000') + BigInt('0x' + randomBytes(6).toString('hex'));
const requester = () => createHmac('sha256', key).update('fam-ru-recovery-v1\0' + issuer + '\0' + subject).digest('hex');
let ownKey;
try {
  await driver.ready();
  const client = query(driver);
  const sql = (parts, ...values) => { const statement = client(parts, ...values); statement.on('error', () => {}); return statement; };
  // This fixture contains synthetic values only. Keep the application error
  // response generic while exposing database diagnostics to this CI test.
  sql.begin = callback => client.begin(async tx => {
    try { return await callback(tx); }
    catch (error) { console.error('SYNTHETIC_RECOVERY_YDB_ERROR', error.message); throw error; }
  });
  const origin = 'https://synthetic.example.invalid';
  const handler = createAccountRecoveryRequests({ sql, origin, key,
    authenticate: async () => ({ issuer, subject: String(subject) }),
    stepUpCookie: { read: () => Math.floor(Date.now() / 1000) } });
  const req = method => ({ method, headers: { origin } });
  ownKey = requester();
  assert.equal((await handler(req('GET'))).body.ticket, null);
  const first = await handler(req('POST'));
  assert.equal(first.status, 200);
  assert.equal((await handler(req('POST'))).body.ticket, first.body.ticket);
  subject++; assert.equal((await handler(req('GET'))).body.ticket, null);
  console.log('SYNTHETIC_RECOVERY_INTAKE_PASS');
  await sql`DELETE FROM fam_account_recovery_requests WHERE requester_key=${ownKey};`;
  ownKey = null;
} finally {
  await driver.close();
}
