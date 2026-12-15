const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    const dir = process.env.FAM_EVIDENCE_DIR;
    const size = { width: 390, height: 844 };
    const page = await browser.newPage({ viewport: size, isMobile: true, hasTouch: true,
      recordVideo: dir ? { dir, size } : undefined });
    const base = process.env.FAM_PREVIEW_URL || "http://127.0.0.1:3000";
    assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
    const unexpected = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (/volna-banner-\d+\.jpg/.test(url.pathname)) unexpected.push(url.pathname);
      return url.origin === new URL(base).origin ? route.continue() : route.abort();
    });
    await page.goto(base + "/?fam-preview=sandbox&fam-demo=1&fam-holiday=soviet");
    const box = page.locator("#bannerCarousel");
    await page.waitForSelector(".has-fam-campaign");
    await page.evaluate(() => {
      window.staleFrames = 0;
      function check() {
        const mode = FAMHoliday.getMode();
        const images = document.querySelectorAll("#bannerCarousel .hero-img img[data-fam-campaign-original]");
        if (images.length !== 11 || [...images].some(img => !img.src.includes("/campaign/" + mode + "-"))) window.staleFrames++;
        requestAnimationFrame(check);
      }
      check();
    });
    // Mobile browsers may retain both hover and focus on a tapped theme.
    await box.locator('.fam-holiday-mode-card[data-fam-holiday-mode="fairytale"]').tap();
    assert.equal(await page.evaluate(() => FAMHoliday.getMode()), "fairytale");
    const initial = await box.evaluate(el => el.scrollLeft);
    await page.waitForFunction(x => Math.abs(document.querySelector("#bannerCarousel").scrollLeft - x) > 250, initial, { timeout: 24000 });
    console.log("Autoplay passed");
    const session = await page.context().newCDPSession(page);
    for (const mode of ["soviet", "fairytale", "evening"]) {
      await page.evaluate(m => FAMHoliday.setMode(m), mode);
      await page.waitForTimeout(600);
      assert.ok(await page.locator(".winter-festoon").evaluate(el => el.offsetWidth > 50 && el.firstChild.offsetHeight > 10));
      assert.equal(await page.locator("header .logo-text").isVisible(), false);
      const old = await box.evaluate(el => el.scrollLeft);
      const { y, height } = await box.boundingBox();
      for (let i = 0; i <= 10; i++) {
        await session.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [{x: 340 - i*27, y: y+height/2}] });
        await page.waitForTimeout(28);
      }
      await session.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
      await page.waitForTimeout(850);
      assert.ok(Math.abs(await box.evaluate(el => el.scrollLeft) - old) > 100);
      for (const n of [9, 3, 5, 0]) {
        await page.locator("#heroDots button").nth(n).evaluate(el => el.click());
        await page.waitForTimeout(n === 3 ? 90 : 1100);
      }
      console.log(mode, "swipe + dots");
    }
    for (const tab of ["messages", "board"]) await page.locator('[data-tab="' + tab + '"]').click();
    await page.waitForTimeout(500);
    assert.deepEqual(unexpected, []);
    assert.equal(await page.evaluate(() => window.staleFrames), 0);
    await page.context().close();
    if (dir) await page.video().saveAs(dir + "/carousel.webm");
  } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1;});
