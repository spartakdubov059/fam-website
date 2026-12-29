import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

test('local launcher selects an available loopback port by default', async () => {
  const source = fileURLToPath(new URL('./start-local.command', import.meta.url));
  const launcher = existsSync(source) ? source : fileURLToPath(new URL('../../start-local.command', import.meta.url));
  const env = { ...process.env, FAM_RU_PREVIEW_NO_OPEN:'1' };
  delete env.PORT;
  const child = spawn('/bin/bash', [launcher], { env, stdio:['ignore','pipe','pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', () => {});
  const exited = new Promise(resolve => child.once('exit', resolve));
  try {
    let ready = false;
    for (let i=0; i<100 && child.exitCode === null; i++) {
      const origin = /Откройте (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      const token = /Пароль этого запуска: ([A-Za-z0-9_-]{43})/.exec(output)?.[1];
      if (origin && token) {
        try {
          const response = await fetch(origin + '/api/health', { headers:{
            authorization:'Basic ' + Buffer.from('demo:' + token).toString('base64') } });
          if (response.ok) { ready = true; break; }
        } catch {}
      }
      await delay(100);
    }
    assert.ok(ready, 'Automatic local port did not start');
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
  }
});

test('local launcher cannot inherit real OAuth or external bind configuration', async () => {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const sourceLauncher = fileURLToPath(new URL('./start-local.command', import.meta.url));
  const launcher = existsSync(sourceLauncher) ? sourceLauncher
    : fileURLToPath(new URL('../../start-local.command', import.meta.url));
  const child = spawn('/bin/bash', [launcher], { env: {
    ...process.env, PORT: String(port), FAM_RU_PREVIEW_NO_OPEN: '1',
    FAM_RU_PREVIEW_REAL_YANDEX: '1', FAM_RU_YANDEX_CLIENT_ID: 'synthetic-client',
    FAM_RU_PREVIEW_YANDEX_SESSION_SECRET: 'a'.repeat(43),
    FAM_RU_PREVIEW_BIND: '0.0.0.0', FAM_RU_PREVIEW_TRUST_TLS_PROXY: '1',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', () => {});
  const exited = new Promise(resolve => child.once('exit', resolve));
  try {
    let token;
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      token = /Пароль этого запуска: ([A-Za-z0-9_-]{43})/.exec(output)?.[1];
      if (token) {
        try {
          const response = await fetch('http://127.0.0.1:' + port + '/auth/yandex/start', {
            headers: { authorization: 'Basic ' + Buffer.from('demo:' + token).toString('base64') },
          });
          if (response.ok) {
            const html = await response.text();
            assert.match(html, /Синтетический вход/);
            assert.doesNotMatch(html, /real-start/);
            return;
          }
        } catch (error) {
          if (error.code === 'ERR_ASSERTION') throw error;
        }
      }
      await delay(100);
    }
    assert.fail('Local preview did not start');
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
  }
});
