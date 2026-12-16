const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const baseUrl = process.env.HOLIDAY_PREVIEW_URL || "http://127.0.0.1:4173";
const screenshotDir = process.env.HOLIDAY_SCREENSHOT_DIR || "/workspace/fam-preview-screenshots";
const concepts = [
  { slug: "fairytale", title: "Сказочный Новый год" },
  { slug: "cinematic", title: "Кинематографическая зима" },
  { slug: "youth", title: "Молодёжный Новый год" },
];
  const performanceChecks = [];

(async () => {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const failures = [];

  for (const concept of concepts) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
    await page.addInitScript(() => {
      window.__holidayFrameCount = 0;
      const request = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => request((time) => {
        window.__holidayFrameCount++;
        callback(time);
      });
    });
    page.on("pageerror", (error) => failures.push(`${concept.slug}: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") failures.push(`${concept.slug}: ${message.text()}`);
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`${baseUrl}/concepts/${concept.slug}.html`, { waitUntil: "networkidle" });
    await page.locator(".hero-art").evaluate((image) => image.decode());
    assert.equal(await page.locator("body").getAttribute("data-concept"), concept.slug);
    assert.equal(await page.locator("h1").count(), 1);
    assert.ok(await page.locator(".hero-art").evaluate((image) => image.naturalWidth >= 1600));
    assert.equal(await page.locator(".snowfall").evaluate((canvas) => getComputedStyle(canvas).display !== "none"), true);
    await page.screenshot({ path: path.join(screenshotDir, `${concept.slug}-desktop.png`), fullPage: true, animations: "disabled" });

    for (const width of [360, 375, 390, 430, 768, 1024]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 1024 });
      await page.waitForTimeout(60);
      const size = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth }));
      assert.ok(size.width <= size.viewport + 1, `${concept.slug} at ${width}px: horizontal overflow ${size.width} > ${size.viewport}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    if (concept.slug === "cinematic") {
      assert.equal(await page.locator(".cinema-meta").evaluate((element) => getComputedStyle(element).flexWrap), "wrap");
    }
    await page.screenshot({ path: path.join(screenshotDir, `${concept.slug}-mobile.png`), fullPage: true, animations: "disabled" });

    const snow = page.locator("[data-snow-toggle]");
    assert.equal(await snow.getAttribute("aria-pressed"), "true");
    await page.waitForTimeout(300);
    const activeFrames = await page.evaluate(() => window.__holidayFrameCount);
    assert.ok(activeFrames >= 5, `${concept.slug}: snow animation did not advance while enabled (${activeFrames} frames)`);
    await snow.click();
    assert.equal(await snow.getAttribute("aria-pressed"), "false");
    const stoppedAt = await page.evaluate(() => window.__holidayFrameCount);
    await page.waitForTimeout(500);
    const settledAt = await page.evaluate(() => window.__holidayFrameCount);
    assert.ok(settledAt - stoppedAt <= 2, `${concept.slug}: animation frame loop continued after snow was disabled (${settledAt - stoppedAt} frames)`);
    performanceChecks.push({ concept: concept.slug, activeFramesIn300ms: activeFrames, framesIn500msAfterDisable: settledAt - stoppedAt });
    assert.equal(await page.locator(".snowfall").evaluate((canvas) => getComputedStyle(canvas).pointerEvents), "none");
    await page.locator("[data-ornament]").first().click();
    assert.equal(await page.locator("[data-ornament]").first().getAttribute("aria-pressed"), "true");
    const surprise = page.locator("[data-surprise]").first();
    await surprise.click();
    assert.equal(await surprise.getAttribute("aria-expanded"), "true");
    assert.ok(await page.locator("[data-surprise-note].is-open").count());
    const track = page.locator("[data-carousel-track]");
    await page.locator('[data-carousel][data-direction="1"]').click();
    await page.waitForTimeout(450);
    assert.ok(await track.evaluate((element) => element.scrollLeft > 0), `${concept.slug}: carousel did not advance`);
    await page.locator("[data-demo-action]").first().click();
    assert.ok(await page.locator("[data-toast].is-visible").count());
    await page.close();
  }

  const reduced = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await reduced.emulateMedia({ reducedMotion: "reduce" });
  await reduced.goto(`${baseUrl}/concepts/fairytale.html`, { waitUntil: "networkidle" });
  assert.equal(await reduced.locator("body").evaluate((element) => element.classList.contains("motion-off")), true);
  assert.equal(await reduced.locator(".snowfall").evaluate((canvas) => getComputedStyle(canvas).display), "none");
  await reduced.close();

  const expired = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await expired.goto(`${baseUrl}/concepts/fairytale.html?demoDate=2027-02-01`, { waitUntil: "networkidle" });
  assert.equal(await expired.locator("body").evaluate((element) => element.classList.contains("season-disabled")), true);
  assert.equal(await expired.locator("[data-season-ended]").isVisible(), true);
  assert.equal(await expired.locator(".story-hero").evaluate((element) => getComputedStyle(element).display), "none");
  await expired.close();

  await browser.close();
  assert.deepEqual(failures, [], failures.join("\n"));
  process.stdout.write(JSON.stringify({ concepts: concepts.map((item) => item.slug), viewports: [360, 375, 390, 430, 768, 1024, 1440], interactions: ["snow-toggle", "ornament", "surprise", "carousel", "toast"], performanceChecks, reducedMotion: "passed", cutoff: "passed", screenshots: screenshotDir }, null, 2) + "\n");
})().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
