const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.FAM_PREVIEW_URL || 'http://127.0.0.1:3000';
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const production = [];
  page.on('request', request => { if (request.url().includes('tfacqpljrvfpcrhdovbu.supabase.co')) production.push(request.url()); });
  page.on('pageerror', error => { throw error; });
  await page.goto(`${base}/?fam-preview=sandbox&fam-holiday=fairytale&fam-demo=1`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.FAMPreviewDemoData && window.FAMHolidayDebug);
  assert.equal(await page.locator('#bannerCarousel > .hero-img').count(), 11, 'current Volna campaign banners missing');
  assert.equal(await page.locator('#bannerCarousel > .fam-holiday-mode-banner').count(), 1, 'preview selector banner missing');
  assert.equal(await page.locator('#listingsGrid .l-card').count(), 5, 'synthetic listing fixtures missing');
  for (const image of await page.locator('#listingsGrid .l-card img').all()) {
    await image.evaluate(img => img.decode());
    assert.ok(await image.evaluate(img => img.naturalWidth > 0), 'synthetic listing photograph did not load');
  }
  await page.locator('.fam-holiday-demo > summary').click();
  assert.equal(await page.locator('.fam-holiday-demo-events button').count(), 7, 'fairytale demo event controls missing');
  await page.evaluate(() => window.FAMHolidayDebug.setSnowRate(5));
  const before = await page.evaluate(() => window.FAMHolidayDebug.getSnowLevels());
  await page.waitForTimeout(15_000);
  const after = await page.evaluate(() => window.FAMHolidayDebug.getSnowLevels());
  assert.ok(after.some((level, index) => level > before[index]), `snow banks did not grow: ${before} -> ${after}`);
  await page.locator('#searchInput').fill('шарф');
  await page.waitForTimeout(450);
  assert.equal(await page.locator('#listingsGrid .l-card').count(), 1, 'synthetic search did not filter the listing');
  await page.locator('#searchInput').fill('');
  await page.waitForTimeout(450);
  await page.locator('#tabbar [data-tab="messages"]').click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#messagesSection').evaluate(el => !el.classList.contains('hidden')), true, 'messages tab did not open');
  await page.evaluate(() => {
    const form = document.createElement('form');
    form.innerHTML = '<button type="submit">submit test</button>';
    document.body.append(form); form.requestSubmit(); form.remove();
  });
  assert.equal(await page.locator('.fam-preview-readonly-note').count(), 1, 'write action did not show the read-only notice');
  assert.deepEqual(production, [], 'preview contacted production');
  await browser.close();
  console.log(JSON.stringify({ syntheticListings: 5, localPhotos: 5, carousel: '11 Volna campaign slides + one preview selector', demoControls: 7, snowAccumulation: 'grew within 15 seconds at preview acceleration', search: 'passed', messagesNavigation: 'passed', writes: 'blocked in read-only mode', productionRequests: 0 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
