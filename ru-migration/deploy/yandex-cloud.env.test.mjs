import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));

test('Yandex Cloud example uses the documented serverless YDB connection URL shape', async () => {
  const contents = await readFile(path.join(directory, 'yandex-cloud.env.example'), 'utf8');
  const match = contents.match(/^FAM_RU_DATABASE_URL=(\S+)$/m);
  assert.ok(match, 'example must define FAM_RU_DATABASE_URL');

  const url = new URL(match[1]);
  assert.equal(url.protocol, 'grpcs:');
  assert.equal(url.hostname, 'ydb.serverless.yandexcloud.net');
  assert.equal(url.port, '2135');
  assert.equal(url.pathname, '/');
  assert.equal(url.searchParams.get('database'),
    '/ru-central1/REPLACE_WITH_FOLDER_ID/REPLACE_WITH_DATABASE_ID');
  assert.equal(url.username, '');
  assert.equal(url.password, '');
});
