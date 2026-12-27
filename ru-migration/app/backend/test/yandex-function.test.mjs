import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestHandler } from '../server.mjs';
import { createYandexFunctionHandler } from '../yandex-function.mjs';
import cloudFunction from '../cloud-function.cjs';
import { createListingsApi } from '../services/listings-api.mjs';
import { createYandexIdAuth } from '../auth/yandex-id.mjs';

test('Yandex Cloud Functions CommonJS entrypoint loads the ES module handler', async () => {
  const version = 'a'.repeat(20);
  const response = await cloudFunction.handler({ httpMethod: 'GET', path: '/', headers: {}, body: '',
    requestContext: { apiGateway: { operationContext: { expectedFunctionVersionId: version } } } }, { functionVersion: version });
  assert.ok([200, 503].includes(response.statusCode));
  if (response.statusCode === 503) {
    assert.match(response.headers['content-type'], /application\/json/);
    assert.deepEqual(JSON.parse(response.body), { ok: false, error: 'backend_not_ready' },
      'an unconfigured isolated copy must fail closed without preventing module loading');
  } else {
    assert.match(response.headers['content-type'], /text\/html/);
    assert.match(response.body, /<title>Волна — Свои рядом<\/title>/);
  }
});

test('gateway version binding rejects missing or reassigned versions before handling requests', async () => {
  let calls = 0;
  const handler = createYandexFunctionHandler({ requireGatewayVersionBinding: true, requestHandler: async (_req, res) => {
    calls++; res.writeHead(200); res.end('ok');
  } });
  const version = 'a'.repeat(20);
  const event = { httpMethod: 'GET', url: '/', requestContext: { apiGateway: { operationContext: { expectedFunctionVersionId: version } } } };
  for (const [request, context] of [[{}, {}], [event, {}], [event, { functionVersion: 'b'.repeat(20) }],
    [{ ...event, requestContext: { apiGateway: { operationContext: { expectedFunctionVersionId: '$latest' } } } }, { functionVersion: '$latest' }]]) {
    const response = await handler(request, context);
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).error, 'function_version_unverified');
  }
  assert.equal(calls, 0);
  assert.equal((await handler(event, { functionVersion: version })).statusCode, 200);
  assert.equal(calls, 1);
});

test('Yandex function adapter serves the existing static Russian frontend with security headers', async () => {
  const handler = createYandexFunctionHandler({ requestHandler: createRequestHandler() });
  const response = await handler({ httpMethod: 'GET', path: '/', headers: {}, body: '' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.isBase64Encoded, false);
  assert.match(response.headers['content-type'], /text\/html/);
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.equal(response.headers['strict-transport-security'], 'max-age=31536000');
  assert.match(response.body, /<title>Волна — Свои рядом<\/title>/);
});

test('Yandex function adapter routes readiness requests and preserves query parameters', async () => {
  const handler = createYandexFunctionHandler({ requestHandler: createRequestHandler({
    getReadiness: async () => ({ ready: true, mode: 'synthetic' }),
  }) });
  const response = await handler({ httpMethod: 'GET', path: '/api/health',
    multiValueQueryStringParameters: { check: ['one', 'two'] }, headers: {}, body: '' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ready: true, mode: 'synthetic' });
});

test('API Gateway path and separate query values reach OAuth callbacks intact', async () => {
  const handler = createYandexFunctionHandler({ requestHandler: async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ url: req.url }));
  } });
  const event = { httpMethod: 'GET', url: '/auth/yandex/callback', path: '/{proxy+}',
    multiValueQueryStringParameters: { code: ['synthetic'], state: ['first', 'second'] } };
  const response = await handler(event);
  assert.equal(JSON.parse(response.body).url, '/auth/yandex/callback?code=synthetic&state=first&state=second');
  const raw = await handler({ ...event, url: '/auth/yandex/callback?code=raw&state=original' });
  assert.equal(JSON.parse(raw.body).url, '/auth/yandex/callback?code=raw&state=original');
  const invalid = await handler({ httpMethod: 'GET', url: '//other.example', path: '//other.example' });
  assert.equal(JSON.parse(invalid.body).url, '/');
});

test('Yandex login completes through the gateway with separately supplied callback parameters', async () => {
  const registered = [];
  const auth = createYandexIdAuth({ clientId: 'synthetic-client',
    redirectUri: 'https://example.test/auth/yandex/callback', sessionSecret: 'synthetic-session-secret-at-least-32-bytes',
    sessionStore: { register: async value => { registered.push(value); return true; }, isActive: async () => true, revoke: async () => true },
    fetchImpl: async url => ({ ok: true, json: async () => url.includes('/token')
      ? { access_token: 'synthetic-token', token_type: 'bearer' }
      : { client_id: 'synthetic-client', id: '123456789' } }) });
  const handler = createYandexFunctionHandler({ requestHandler: createRequestHandler({ authApi: auth.handle }) });
  const start = await handler({ httpMethod: 'GET', url: '/auth/yandex/start', headers: {} });
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = start.multiValueHeaders['set-cookie'][0].split(';')[0];
  const callback = await handler({ httpMethod: 'GET', url: '/auth/yandex/callback', path: '/{proxy+}',
    multiValueQueryStringParameters: { code: ['synthetic-code'], state: [state] }, headers: { cookie } });
  assert.equal(callback.statusCode, 303);
  assert.equal(callback.headers.location, '/');
  assert.equal(registered.length, 1);
  assert.ok(callback.multiValueHeaders['set-cookie'].some(value => value.startsWith('__Host-fam_ru_session=')));
});

test('Yandex function adapter forwards invocation context only to the backend handler', async () => {
  const context = { token: { access_token: 'synthetic-context-token' } };
  let received;
  const handler = createYandexFunctionHandler({ requestHandler: async (_req, res, invocation) => {
    received = invocation;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  } });
  await handler({ httpMethod: 'GET', path: '/', headers: {}, body: '' }, context);
  assert.equal(received, context);
});

test('Yandex function context IAM token reaches the email sender without returning to the browser', async () => {
  const iamToken = 'synthetic-function-iam-token-0123456789';
  let sent;
  let savedChallenge;
  const repository = {
    getActiveAccountSuspension: async () => null,
    startRoleEmailVerification: async challenge => { savedChallenge = challenge; return { ok: true }; },
    verifyRoleEmailVerification: async () => ({ ok: false }),
    isRoleEmailVerified: async () => false,
  };
  const listingsApi = createListingsApi({
    authenticate: async () => ({ issuer: 'https://login.yandex.ru', subject: 'synthetic-student', email: 'student@example.test' }),
    resolveActor: async () => ({ id: 'synthetic-student-id', school_id: 'synthetic-school', role: 'student' }),
    repository,
    verificationKey: 'synthetic verification key longer than thirty-two bytes',
    sendRoleVerificationEmail: async value => { sent = value; },
  });
  const handler = createYandexFunctionHandler({ requestHandler: createRequestHandler({ listingsApi }) });
  const response = await handler({ httpMethod: 'POST', path: '/api/v1/role-requests/email-verification',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send' }) },
  { token: { access_token: iamToken, token_type: 'Bearer' } });

  assert.equal(response.statusCode, 202);
  assert.deepEqual(JSON.parse(response.body), { ok: true, sent: true, already_verified: false });
  assert.equal(sent.accessToken, iamToken);
  assert.equal(sent.to, 'student@example.test');
  assert.equal(JSON.stringify(savedChallenge).includes(iamToken), false);
  assert.equal(JSON.stringify(response).includes(iamToken), false, 'the function IAM token is never returned to the browser');
});

test('Yandex function adapter preserves repeated Set-Cookie headers', async () => {
  const handler = createYandexFunctionHandler({ requestHandler: async (_req, res) => {
    res.writeHead(303, { location: '/', 'set-cookie': ['state=; Path=/; Max-Age=0', 'session=synthetic; Path=/; HttpOnly'] });
    res.end();
  } });
  const response = await handler({ httpMethod: 'GET', path: '/', headers: {}, body: '' });
  assert.equal(response.statusCode, 303);
  assert.deepEqual(response.multiValueHeaders['set-cookie'], ['state=; Path=/; Max-Age=0', 'session=synthetic; Path=/; HttpOnly']);
  assert.equal(response.headers['set-cookie'], undefined);
});

test('Yandex function adapter suppresses HEAD and no-content response bodies', async () => {
  const handler = createYandexFunctionHandler({ requestHandler: async (req, res) => {
    res.writeHead(req.method === 'HEAD' ? 200 : 204, {
      'content-type': 'text/plain; charset=utf-8', 'content-length': '12',
    });
    res.end('representation');
  } });

  const head = await handler({ httpMethod: 'HEAD', path: '/', headers: {}, body: '' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], '12');

  const noContent = await handler({ httpMethod: 'GET', path: '/', headers: {}, body: '' });
  assert.equal(noContent.statusCode, 204);
  assert.equal(noContent.body, '');
});

test('Yandex function adapter decodes request bytes and returns binary media as base64', async () => {
  const observed = [];
  const handler = createYandexFunctionHandler({ requestHandler: async (req, res) => {
    for await (const chunk of req) observed.push(chunk);
    res.writeHead(200, { 'content-type': 'image/webp' });
    res.end(Buffer.from([0x52, 0x49, 0x46, 0x46, 0x01]));
  } });
  const requestBytes = Buffer.from([0, 1, 2, 255]);
  const response = await handler({ httpMethod: 'POST', path: '/api/v1/media/pending', headers: {
    'Content-Type': 'application/octet-stream',
  }, body: requestBytes.toString('base64'), isBase64Encoded: true });
  assert.deepEqual(Buffer.concat(observed), requestBytes);
  assert.equal(response.isBase64Encoded, true);
  assert.deepEqual(Buffer.from(response.body, 'base64'), Buffer.from([0x52, 0x49, 0x46, 0x46, 0x01]));
});

test('Yandex function adapter rejects malformed base64 and hides backend exceptions', async () => {
  const invalid = createYandexFunctionHandler({ requestHandler: async () => { throw new Error('sensitive backend detail'); } });
  const badBody = await invalid({ httpMethod: 'POST', path: '/', headers: {}, body: '***', isBase64Encoded: true });
  assert.equal(badBody.statusCode, 400);
  assert.equal(badBody.headers['x-frame-options'], 'DENY');
  const failure = await invalid({ httpMethod: 'GET', path: '/', headers: {}, body: '' });
  assert.equal(failure.statusCode, 500);
  assert.equal(failure.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.doesNotMatch(failure.body, /sensitive/);
});

test('function transport rejects oversized bodies before invoking the API', async () => {
  let calls = 0;
  const handler = createYandexFunctionHandler({ requestHandler: async (req, res) => {
    calls++;
    let bytes = 0;
    for await (const chunk of req) bytes += chunk.length;
    res.writeHead(200); res.end(String(bytes));
  } });
  const limit = 5 * 1024 * 1024;
  const atLimit = Buffer.alloc(limit).toString('base64');
  const accepted = await handler({ httpMethod: 'POST', path: '/api/v1/media/pending', body: atLimit, isBase64Encoded: true });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.body, String(limit));
  for (const event of [
    { body: Buffer.alloc(limit + 1).toString('base64'), isBase64Encoded: true },
    { body: 'я'.repeat(limit / 2 + 1) },
    { body: { value: 'x'.repeat(limit) } },
  ]) {
    const response = await handler({ httpMethod: 'POST', path: '/api/v1/media/pending', ...event });
    assert.equal(response.statusCode, 413);
    assert.equal(JSON.parse(response.body).error, 'request_too_large');
  }
  assert.equal(calls, 1);
});
