const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const baseUrl = process.env.FAM_PREVIEW_URL || "http://127.0.0.1:3000";
const screenshots = process.env.FAM_SCREENSHOT_DIR || path.join(os.tmpdir(), "fam-integration-screenshots");
const concepts = ["fairytale", "soviet", "evening"];
const widths = [360, 375, 390, 430, 768, 1024, 1440];
const syntheticCalls = [];
const productionCalls = [];
let browser;
const performanceSamples = [];

async function scriptDuration(client) {
  const { metrics } = await client.send("Performance.getMetrics");
  return metrics.find((metric) => metric.name === "ScriptDuration")?.value ?? 0;
}

(async () => {
  fs.mkdirSync(screenshots, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const consoleErrors = [];
  async function createPage(width = 1440) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    await page.route("**/__fam-synthetic/**", async (route) => {
      const request = route.request();
      syntheticCalls.push({ method: request.method(), pathname: new URL(request.url()).pathname });
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "apikey, authorization, x-client-info, content-type, accept, accept-profile, content-profile, prefer, range, x-upsert",
        "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
        "content-type": "application/json",
        "cache-control": "no-store"
      };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (new URL(request.url()).pathname.startsWith("/auth/v1/")) {
        return route.fulfill({ status: 401, headers, body: JSON.stringify({ code: "synthetic_guest", message: "Synthetic guest session" }) });
      }
      if (new URL(request.url()).pathname.startsWith("/storage/v1/")) {
        return route.fulfill({ status: 404, headers, body: JSON.stringify({ message: "No synthetic media uploaded" }) });
      }
      return route.fulfill({ status: 200, headers, body: "[]" });
    });
    page.on("request", (request) => {
      if (request.url().startsWith("https://tfacqpljrvfpcrhdovbu.supabase.co/")) productionCalls.push(request.url());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    return page;
  }

  const baseline = await createPage();
  await baseline.goto(`${baseUrl}/?fam-preview=sandbox`, { waitUntil: "networkidle" });
  assert.equal(await baseline.evaluate(() => window.FAMPreviewSandbox), true);
  assert.equal(await baseline.locator("[data-fam-preview-sandbox]").count(), 0, "sandbox service notice must not occupy the user interface");

  const boundary = await browser.newPage();
  const probeRequests = [];
  const probeFailures = [];
  const probeResponses = [];
  boundary.on("request", (request) => {
    if (request.url().includes("example.invalid")) probeRequests.push(request.url());
  });
  boundary.on("requestfailed", (request) => {
    if (request.url().includes("example.invalid")) probeFailures.push(request.failure()?.errorText || "unknown");
  });
  boundary.on("response", (response) => {
    if (response.url().includes("example.invalid")) probeResponses.push(response.url());
  });
  await boundary.goto(`${baseUrl}/?fam-preview=sandbox`, { waitUntil: "networkidle" });
  const blockedTransport = await boundary.evaluate(async () => {
    const waitForPolicyBlock = (start) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 2000);
      const onViolation = (event) => {
        if (event.effectiveDirective !== "connect-src" || !event.blockedURI.includes("example.invalid")) return;
        clearTimeout(timer);
        document.removeEventListener("securitypolicyviolation", onViolation);
        resolve({ directive: event.effectiveDirective, blockedURI: event.blockedURI });
      };
      document.addEventListener("securitypolicyviolation", onViolation);
      start();
    });
    const xhr = await waitForPolicyBlock(() => {
      const request = new XMLHttpRequest();
      request.onerror = () => {};
      request.open("GET", "https://example.invalid/preview-xhr-probe");
      request.send();
    });
    const websocket = await waitForPolicyBlock(() => {
      const socket = new WebSocket("wss://example.invalid/preview-websocket-probe");
      socket.onerror = () => {};
    });
    return { xhr, websocket };
  });
  assert.equal(blockedTransport.xhr?.directive, "connect-src", "sandbox CSP did not block a direct off-origin XHR");
  assert.equal(blockedTransport.websocket?.directive, "connect-src", "sandbox CSP did not block a direct off-origin WebSocket");
  assert.deepEqual(probeRequests, ["https://example.invalid/preview-xhr-probe"]);
  assert.equal(probeFailures.length, 1, "the browser must cancel the direct external XHR");
  assert.match(probeFailures[0], /csp|blocked/i, "the external XHR must fail because of the browser policy");
  assert.deepEqual(probeResponses, [], "the blocked external probe must not receive a response");
  await boundary.close();
  await baseline.evaluate(() => {
    sessionStorage.setItem("fam-holiday-test-session", "keep");
    const form = document.createElement("form");
    form.innerHTML = '<button type="submit">synthetic submit probe</button>';
    document.body.append(form);
    form.requestSubmit();
    form.remove();
    const action = document.createElement("button");
    action.dataset.action = "logout";
    document.body.append(action);
    window.__blockedActionProbe = !action.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    action.remove();
  });
  assert.equal(await baseline.evaluate(() => window.__blockedActionProbe), true, "non-allowlisted business actions must be blocked in preview");
  await baseline.waitForSelector("#boardSection #bannerCarousel");
  await baseline.waitForTimeout(500);
  assert.equal(await baseline.locator("body").evaluate((body) => body.classList.contains("fam-holiday-enabled")), false);
  assert.equal(await baseline.locator(".fam-holiday-scene").count(), 0);
  assert.equal(await baseline.locator(".fam-holiday-tools").count(), 0, "concept picker must stay out of the regular interface");
  const coreBefore = await baseline.evaluate(() => ({
    tabs: document.querySelectorAll("#tabbar [data-tab]").length,
    modals: document.querySelectorAll(".modal[role=dialog]").length,
    banners: document.querySelectorAll("#bannerCarousel > .hero-slide").length,
    categories: document.querySelectorAll(".cat-tile[data-cat]").length,
    search: Boolean(document.querySelector("#searchInput")),
    main: Boolean(document.querySelector("#mainContent"))
  }));
  assert.deepEqual(coreBefore.tabs, 4);
  assert.ok(coreBefore.modals >= 4);
  assert.ok(coreBefore.banners >= 6);
  assert.equal(coreBefore.categories, 4);
  assert.equal(coreBefore.search, true);
  assert.equal(coreBefore.main, true);
  await baseline.screenshot({ path: path.join(screenshots, "baseline-desktop.png"), fullPage: true, animations: "disabled" });
  await baseline.setViewportSize({ width: 390, height: 844 });
  await baseline.screenshot({ path: path.join(screenshots, "baseline-mobile.png"), fullPage: true, animations: "disabled" });
  await baseline.setViewportSize({ width: 1440, height: 900 });
  const desktopPerf = await baseline.context().newCDPSession(baseline);
  await desktopPerf.send("Performance.enable");
  let start = await scriptDuration(desktopPerf);
  await baseline.waitForTimeout(1200);
  let mark = await scriptDuration(desktopPerf);
  await baseline.evaluate(() => window.FAMHoliday.setMode("fairytale"));
  await baseline.waitForTimeout(1200);
  let active = await scriptDuration(desktopPerf);
  await baseline.evaluate(() => window.FAMHoliday.disable());
  await baseline.waitForTimeout(1200);
  let off = await scriptDuration(desktopPerf);
  performanceSamples.push({ viewport: 1440, baselineScriptMs: Math.round((mark - start) * 1000), enabledScriptMs: Math.round((active - mark) * 1000), disabledScriptMs: Math.round((off - active) * 1000) });

  await baseline.setViewportSize({ width: 390, height: 844 });
  start = await scriptDuration(desktopPerf);
  await baseline.waitForTimeout(1200);
  mark = await scriptDuration(desktopPerf);
  await baseline.evaluate(() => window.FAMHoliday.setMode("soviet"));
  await baseline.waitForTimeout(1200);
  active = await scriptDuration(desktopPerf);
  await baseline.evaluate(() => window.FAMHoliday.disable());
  await baseline.waitForTimeout(1200);
  off = await scriptDuration(desktopPerf);
  performanceSamples.push({ viewport: 390, baselineScriptMs: Math.round((mark - start) * 1000), enabledScriptMs: Math.round((active - mark) * 1000), disabledScriptMs: Math.round((off - active) * 1000) });
  await desktopPerf.detach();
  await baseline.close();

  const coreAfter = [];
  const frameStats = [];
  for (const concept of concepts) {
    const page = await createPage();
    await page.addInitScript(() => {
      window.__famHolidayFrames = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => raf((time) => { window.__famHolidayFrames++; callback(time); });
    });
    await page.goto(`${baseUrl}/?fam-preview=sandbox&fam-holiday=${concept}`, { waitUntil: "networkidle" });
    await page.evaluate(() => sessionStorage.setItem("fam-holiday-test-session", "keep"));
    await page.waitForSelector(".fam-holiday-scene");
    await page.locator(".fam-holiday-scene-art").evaluate((img) => img.decode());
    assert.equal(await page.evaluate(() => window.FAMHoliday.getMode()), concept);
    assert.equal(await page.locator(".fam-holiday-overlay").count(), 2);
    assert.equal(await page.locator(".fam-holiday-choice[data-fam-holiday-mode][aria-pressed=true]").count(), 1);
    assert.equal(await page.locator(".fam-holiday-choice[data-fam-holiday-mode]").count(), 3, `${concept}: preview must expose only the three concept choices`);
    assert.equal(await page.locator('[data-fam-holiday-mode="off"], [data-fam-holiday-motion-toggle]').count(), 0, `${concept}: pause and normal-view actions must not appear in the interface`);
    const core = await page.evaluate(() => ({
      tabs: document.querySelectorAll("#tabbar [data-tab]").length,
      modals: document.querySelectorAll(".modal[role=dialog]").length,
      banners: document.querySelectorAll("#bannerCarousel > .hero-slide").length,
      categories: document.querySelectorAll(".cat-tile[data-cat]").length,
      search: Boolean(document.querySelector("#searchInput")),
      main: Boolean(document.querySelector("#mainContent"))
    }));
    assert.deepEqual(core, { ...coreBefore, banners: coreBefore.banners + 1 }, `${concept}: existing app DOM changed while seasonal layer was enabled`);
    assert.equal(await page.locator("#bannerCarousel > .fam-holiday-scene").count(), 1, `${concept}: winter slide must be inside carousel`);
    assert.equal(await page.locator("#boardSection > .fam-holiday-scene").count(), 0, `${concept}: extra banner above carousel remains`);
    coreAfter.push(core);

    const image = await page.locator(".fam-holiday-scene-art").evaluate((img) => ({ width: img.naturalWidth, height: img.naturalHeight }));
    assert.ok(image.width >= 1600, `${concept}: generated art did not load at expected resolution`);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 960 });
      const viewport = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(viewport.scroll <= viewport.width + 1, `${concept} at ${width}px: horizontal overflow ${viewport.scroll} > ${viewport.width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: path.join(screenshots, `${concept}-desktop.png`), fullPage: true, animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(screenshots, `${concept}-mobile.png`), fullPage: true, animations: "disabled" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(220);
    assert.ok(await page.evaluate(() => window.__famHolidayFrames) >= 5, `${concept}: snow did not animate`);
    const runStart = await page.evaluate(() => window.__famHolidayFrames);
    await page.waitForTimeout(1200);
    const runEnd = await page.evaluate(() => window.__famHolidayFrames);
    assert.ok(runEnd - runStart >= 3, `${concept}: seasonal motion did not continue (${runEnd - runStart} frames)`);
    frameStats.push({ concept, framesWhileRunning: runEnd - runStart });

    const scene = page.locator(".fam-holiday-scene");
    await page.locator("#heroDots .hero-dot").first().click();
    await page.waitForTimeout(500);
    await scene.scrollIntoViewIfNeeded();
    const sceneBounds = await scene.boundingBox();
    await page.mouse.move(sceneBounds.x + sceneBounds.width * .78, sceneBounds.y + sceneBounds.height * .38);
    assert.notEqual(await scene.evaluate((el) => el.style.getPropertyValue("--depth-x")), "", `${concept}: 3D parallax did not respond to pointer movement`);
    await page.mouse.move(0, 0);
    assert.equal(await scene.evaluate((el) => el.style.getPropertyValue("--depth-x")), "", `${concept}: parallax state did not reset after leaving the scene`);

    const firstSlide = page.locator("#bannerCarousel > .hero-slide").first();
    const beforeCarousel = await page.locator("#bannerCarousel").evaluate((el) => el.scrollLeft);
    await page.locator("#heroDots .hero-dot").nth(1).click();
    await page.waitForTimeout(350);
    assert.ok(await page.locator("#bannerCarousel").evaluate((el, before) => el.scrollLeft > before, beforeCarousel), `${concept}: existing banner carousel stopped working`);
    assert.ok(await firstSlide.count());

    await page.locator("#authBtn").click({ force: true }).catch(async () => page.locator('[data-action="open-auth"]').first().click());
    assert.equal(await page.locator("#authModal").evaluate((el) => el.classList.contains("open")), true);
    const modalPoint = await page.locator('#authModal [data-action="close-auth-modal"]').boundingBox();
    assert.ok(modalPoint);
    assert.ok(await page.locator("#authModal").evaluate((el) => Number(getComputedStyle(el).zIndex) > 8), `${concept}: seasonal canvas could cover auth dialog`);
    await page.locator('#authModal [data-action="close-auth-modal"]').click();
    assert.equal(await page.locator("#authModal").evaluate((el) => el.classList.contains("open")), false);

    await page.locator('#tabbar [data-tab="messages"]').click();
    await page.waitForTimeout(450);
    assert.equal(await page.locator("#messagesSection").evaluate((el) => !el.classList.contains("hidden")), true);
    assert.equal(await page.evaluate(() => window.FAMHoliday.getMode()), concept, `${concept}: client-side navigation lost the selected concept`);
    assert.equal(await page.locator(".fam-holiday-overlay").count(), 2, `${concept}: navigation duplicated or removed the snowfall canvases`);
    await page.locator('#tabbar [data-tab="board"]').click();
    await page.waitForTimeout(450);

    await page.evaluate(() => window.FAMHoliday.disable());
    assert.equal(await page.evaluate(() => window.FAMHoliday.getMode()), "off");
    assert.equal(await page.locator(".fam-holiday-overlay").count(), 0);
    assert.equal(await page.locator(".fam-holiday-scene").count(), 0);
    assert.equal(await page.locator("#bannerCarousel").count(), 1);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("fam-holiday-test-session")), "keep", `${concept}: seasonal toggle changed session storage`);
    assert.deepEqual(await page.evaluate(() => ({
      tabs: document.querySelectorAll("#tabbar [data-tab]").length,
      modals: document.querySelectorAll(".modal[role=dialog]").length,
      banners: document.querySelectorAll("#bannerCarousel > .hero-slide").length,
      categories: document.querySelectorAll(".cat-tile[data-cat]").length
    })), { tabs: coreBefore.tabs, modals: coreBefore.modals, banners: coreBefore.banners, categories: coreBefore.categories });
    await page.evaluate(() => window.FAMHoliday.setMode("fairytale"));
    assert.equal(await page.evaluate(() => window.FAMHoliday.getMode()), "fairytale", `${concept}: concept picker could not recover from off mode`);
    await page.close();
  }

  const reduced = await createPage(390);
  await reduced.emulateMedia({ reducedMotion: "reduce" });
  await reduced.goto(`${baseUrl}/?fam-preview=sandbox&fam-holiday=soviet`, { waitUntil: "networkidle" });
  assert.ok((await reduced.locator(".fam-holiday-overlay").evaluateAll((els) => els.every((el) => getComputedStyle(el).display === "none"))));
  assert.equal(await reduced.locator("[data-fam-holiday-motion-toggle]").count(), 0);
  await reduced.close();

  const emergency = await createPage(390);
  await emergency.addInitScript(() => { window.FAMHolidayConfig = Object.freeze({ enabled: false, defaultConcept: null, emergencyOff: true }); });
  await emergency.goto(`${baseUrl}/?fam-preview=sandbox&fam-holiday=evening`, { waitUntil: "networkidle" });
  assert.equal(await emergency.evaluate(() => window.FAMHoliday.getMode()), "off");
  assert.equal(await emergency.locator(".fam-holiday-overlay").count(), 0);
  assert.equal(await emergency.locator("#bannerCarousel").count(), 1);
  assert.equal(await emergency.locator(".fam-holiday-scene").count(), 0);
  await emergency.close();

  assert.ok(syntheticCalls.length > 0, "expected app requests to be routed only to the same-origin synthetic API handler");
  assert.deepEqual(productionCalls, [], "preview attempted a request to the live Supabase project");
  await browser.close();
  assert.deepEqual(consoleErrors, [], consoleErrors.join("\n"));
  process.stdout.write(JSON.stringify({ revision: process.env.GIT_COMMIT || "local working tree", concepts: concepts.length, responsiveChecks: concepts.length * widths.length, preservedCoreStructure: "matched baseline DOM counts", interactions: ["existing carousel", "auth dialog open/close", "app tabs", "concept switch", "pointer response", "emergency off", "re-enable"], reducedMotion: "passed", emergencyOff: "passed", syntheticApiRequests: syntheticCalls.length, productionDataRequests: productionCalls.length, animationFrames: frameStats, performanceSamples, screenshots }, null, 2) + "\n");
})().catch((error) => {
  browser?.close().catch(() => {});
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
