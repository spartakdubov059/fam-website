const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const expected = {
  fairytale: ['animal', 'santa_sleigh', 'aurora', 'shooting_star', 'snow_fall'],
  soviet: ['tram', 'car', 'shimmer', 'window_lights', 'snow_fall'],
  evening: ['horse_sleigh', 'moon_cloud', 'chimney_glow', 'footprints', 'flurry', 'snow_fall']
};
const base = process.env.FAM_PREVIEW_URL || 'http://127.0.0.1:3000';
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args:['--no-sandbox','--disable-dev-shm-usage']});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [], production = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.url().includes('tfacqpljrvfpcrhdovbu.supabase.co')) production.push(r.url()); });
  await page.route('**/__fam-synthetic/**', r => r.fulfill({status:200, contentType:'application/json',body:'[]'}));
  let checked=0;
  for (const [mode, ids] of Object.entries(expected)) {
    await page.goto(`${base}/?fam-preview=sandbox&fam-holiday=${mode}&fam-ambient-test=1`, {waitUntil:'networkidle'});
    await page.waitForFunction(() => window.FAMAmbientWorld && document.querySelector('.fam-ambient-world'));
    assert.deepEqual((await page.evaluate(() => window.FAMAmbientWorld.list())).sort(), [...ids].sort());
    for (const id of ids) {
    assert.equal(await page.evaluate(id => window.FAMAmbientWorld.play(id), id), true, `${mode}/${id}: cannot start`);
    const object=page.locator(`.fam-ambient-object[data-event="${id}"]`);
    await object.waitFor();
    assert.equal(await object.evaluate(el => getComputedStyle(el).pointerEvents), 'none', `${mode}/${id}: can block clicks`);
    if (id === 'santa_sleigh') {
      assert.equal(await object.evaluate(el => getComputedStyle(el).backgroundImage.includes('santa-sleigh-sprite.webp')), true, 'sleigh sprite image missing');
      assert.equal(await object.evaluate(el => getComputedStyle(el).backgroundSize), '300% 100%', 'sleigh sprite frames not configured');
    }
    if (await object.evaluate(el => el.tagName === 'IMG')) {
      await object.evaluate(el => el.decode());
      assert.ok(await object.evaluate(el => el.naturalWidth > 0), `${mode}/${id}: image missing`);
    }
    assert.notEqual(await object.evaluate(el => getComputedStyle(el).animationName), 'none', `${mode}/${id}: no animation`);
    assert.equal(await page.evaluate(id => window.FAMAmbientWorld.play(id), id), false, `${mode}/${id}: duplicate event accepted`);
    checked++;
    // Reset each event without a page reload or waiting through its full animation.
    await page.evaluate(() => window.FAMAmbientWorld.reset());
    await page.waitForFunction(() => document.querySelector('.fam-ambient-world'));
    }
  }
  await page.goto(`${base}/?fam-preview=sandbox&fam-holiday=fairytale&fam-ambient-test=1`, {waitUntil:'networkidle'});
  assert.equal(await page.evaluate(() => window.FAMAmbientWorld.play('animal')), true);
  assert.equal(await page.evaluate(() => window.FAMAmbientWorld.play('aurora')), true, 'compatible events did not coexist');
  assert.equal(await page.evaluate(() => window.FAMAmbientWorld.play('santa_sleigh')), false, 'concurrency limit failed');
  assert.equal(await page.locator('.fam-ambient-object').count(), 2);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable:true, value:true}); document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(await page.locator('.fam-ambient-object').count(), 0, 'background tab did not release active effects');
  assert.equal(await page.evaluate(() => window.FAMAmbientWorld.play('animal')), false, 'event started in background');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(`${base}/?fam-preview=sandbox&fam-holiday=fairytale&fam-ambient-test=1`, {waitUntil:'networkidle'});
  assert.equal(await page.evaluate(() => window.FAMAmbientWorld.play('animal')), false, 'reduced motion ignored');
  assert.equal(await page.locator('.fam-ambient-object').count(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.goto(`${base}/?fam-preview=sandbox&fam-holiday=fairytale`, {waitUntil:'networkidle'});
  assert.equal(await page.evaluate(() => typeof window.FAMAmbientWorld), 'undefined', 'test API exposed without explicit test flag');
  assert.equal(await page.evaluate(() => typeof window.FAMHolidayDebug), 'undefined', 'snow debug API exposed without explicit demo flag');
  assert.deepEqual(production, []);
  assert.deepEqual(errors, []);
  await browser.close();
  console.log(JSON.stringify({forcedEvents:checked, reducedMotion:'passed', testApiIsolation:'passed', concurrentEvents:'passed', backgroundTab:'passed', productionRequests:production.length}));
})().catch(err => {console.error(err); process.exitCode=1;});
