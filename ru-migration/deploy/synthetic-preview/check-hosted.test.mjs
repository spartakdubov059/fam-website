import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { checkHostedPreview } from './check-hosted.mjs';
import { createSyntheticPreview } from './server.mjs';

const token = 'a'.repeat(43);
test('requires a clean HTTPS origin and a strong token', async () => {
  for (const origin of ['http://example.invalid', 'https://example.invalid/path',
    'https://user@example.invalid', 'http://127.0.0.1:1234']) {
    await assert.rejects(checkHostedPreview(origin, token));
  }
  await assert.rejects(checkHostedPreview('https://example.invalid', 'short'));
});

test('checks the actual preview through loopback without mutations', async () => {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const server = createSyntheticPreview({ origin, accessToken: token });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  try {
    assert.deepEqual(await checkHostedPreview(origin, token, { allowLoopback: true }),
      { accessGate: true, syntheticHealth: true, home: true });
    await assert.rejects(checkHostedPreview(origin, 'b'.repeat(43), { allowLoopback: true }));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
