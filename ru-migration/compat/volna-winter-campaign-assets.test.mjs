import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { WINTER_MODES, CAMPAIGN_KEYS, campaignAsset, winterCountdown } from '../app/web/winter-season.js';

test('all seasonal campaigns and responsive backgrounds match pinned original blobs', () => {
  const manifest = JSON.parse(readFileSync(new URL('./volna-winter-campaign-manifest.json', import.meta.url)));
  assert.match(manifest.revision, /^[0-9a-f]{40}$/);
  for (const [name, entry] of Object.entries(manifest.files)) {
    const data = readFileSync(new URL('../app/web/assets/winter/' + name, import.meta.url));
    assert.equal(data.toString('ascii', 0, 4), 'RIFF');
    assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    assert.equal(createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex'), entry.git_blob, name);
  }
  for (const mode of Object.keys(WINTER_MODES)) for (let i = 0; i < CAMPAIGN_KEYS.length; i++) {
    const name = campaignAsset(mode, i).split('/').at(-1);
    assert.ok(manifest.files[name], name);
  }
  assert.equal(campaignAsset('off', 0), null);
  assert.equal(campaignAsset('fairytale', 11), null);
});

test('winter countdown uses Moscow midnight and never becomes negative', () => {
  assert.deepEqual(winterCountdown(Date.parse('2026-12-30T20:00:00Z')), {days:1,hours:1,minutes:0});
  assert.deepEqual(winterCountdown(Date.parse('2027-01-01T00:00:00Z')), {days:0,hours:0,minutes:0});
});
