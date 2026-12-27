// Check an unpacked, npm-ci-installed function package without cloud credentials.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

if (process.argv.length !== 3) {
  console.error('Usage: node smoke-yandex-package.mjs UNPACKED_PACKAGE_DIRECTORY');
  process.exit(2);
}
const check = `
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/package.json');
const api = require('./index.cjs'), timer = require('./timer.cjs');
assert.equal(typeof api.handler, 'function');
assert.equal(typeof timer.handler, 'function');
const event = { httpMethod: 'GET', path: '/', headers: {} };
const rejected = await api.handler(event, {});
assert.equal(rejected.statusCode, 503);
assert.equal(JSON.parse(rejected.body).error, 'function_version_unverified');
const version = 'a'.repeat(20);
const context = { functionVersion: version };
event.requestContext = { apiGateway: { operationContext: { expectedFunctionVersionId: version } } };
const page = await api.handler(event, context);
assert.equal(page.statusCode, 200);
assert.match(page.body, /<title>Волна — Свои рядом<\\/title>/);
const health = await api.handler({ ...event, path: '/api/health' }, context);
assert.equal(health.statusCode, 503);
assert.equal(JSON.parse(health.body).ready, false);
const data = await api.handler({ ...event, path: '/api/v1/listings' }, context);
assert.equal(data.statusCode, 503);
console.log('PACKAGE_SMOKE_OK entrypoints, version guard, HTML, closed health and data');
`;
// Do not inherit application credentials or cloud configuration from the caller.
const run = spawnSync(process.execPath, ['--input-type=module', '-e', check], {
  cwd: path.resolve(process.argv[2]), env: { PATH: process.env.PATH || '' }, stdio: 'inherit',
});
if (run.error) console.error(run.error.message);
process.exit(run.status ?? 1);
