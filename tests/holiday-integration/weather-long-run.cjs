const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const baseUrl = process.env.FAM_PREVIEW_URL || "http://127.0.0.1:3000";
const evidenceDir = process.env.FAM_EVIDENCE_DIR || path.join(os.tmpdir(), "fam-weather-evidence");
const runDuration = Math.max(12_000, Number(process.env.FAM_WEATHER_RUN_MS) || 25_000);
const modes = ["fairytale", "soviet", "evening"];

(async () => {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const results = [];
  try {
    for (const mode of modes) {
      const context = await browser.newContext({
        viewport: { width: 430, height: 900 },
        deviceScaleFactor: 1,
        recordVideo: { dir: evidenceDir, size: { width: 430, height: 900 } },
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(() => {
        window.__famWeatherFrames = 0;
        const raf = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = callback => raf(timestamp => { window.__famWeatherFrames++; callback(timestamp); });
      });
      await page.route("**/__fam-synthetic/**", route => {
        const auth = new URL(route.request().url()).pathname.includes("/auth/v1/");
        return route.fulfill({ status: auth ? 401 : 200, contentType: "application/json", body: auth ? '{"message":"synthetic guest"}' : "[]", headers: { "access-control-allow-origin": "*" } });
      });
      await page.goto(`${baseUrl}/?fam-preview=sandbox&fam-demo=1&fam-holiday=${mode}`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => window.FAMHolidayDebug?.getSnowDiagnostics?.().flakes > 0);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable");
      const getMetrics = async () => {
        const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(item => [item.name, item.value]));
        return { scriptSeconds: metrics.ScriptDuration || 0, taskSeconds: metrics.TaskDuration || 0, heapBytes: metrics.JSHeapUsedSize || 0 };
      };
      const started = Date.now();
      const samples = [];
      let nextAt = 0;
      while (Date.now() - started < runDuration) {
        const diag = await page.evaluate(() => window.FAMHolidayDebug.getSnowDiagnostics());
        const metrics = await getMetrics();
        samples.push({ elapsedMs: Date.now() - started, weather: diag.weather, density: diag.density, targetDensity: diag.targetDensity, wind: diag.wind, particles: diag.particleLimit, frames: await page.evaluate(() => window.__famWeatherFrames), metrics });
        if (Date.now() >= nextAt) {
          nextAt = Date.now() + 1000;
          await page.screenshot({ path: path.join(evidenceDir, `weather-${mode}-${Math.round((Date.now() - started) / 1000)}s.png`) });
        }
        await page.waitForTimeout(250);
      }
      const uniqueStates = [...new Set(samples.map(sample => sample.weather))];
      const densityStepMax = Math.max(...samples.slice(1).map((sample, index) => Math.abs(sample.density - samples[index].density)));
      const finalMetrics = await getMetrics();
      const seconds = (Date.now() - started) / 1000;
      const video = page.video();
      await context.close();
      const videoSource = await video.path();
      const videoPath = path.join(evidenceDir, `weather-${mode}-${Math.round(seconds)}s.webm`);
      fs.copyFileSync(videoSource, videoPath);
      assert.ok(uniqueStates.length >= 2, `${mode}: autonomous weather state did not change (${uniqueStates.join(",")})`);
      assert.ok(densityStepMax < .16, `${mode}: snow density jumped abruptly (${densityStepMax})`);
      assert.ok(samples.at(-1).frames > 120, `${mode}: animation frame count was unexpectedly low`);
      assert.deepEqual(errors, [], `${mode}: browser script errors`);
      results.push({ mode, durationSeconds: Number(seconds.toFixed(1)), weatherStates: uniqueStates, maxDensityChangePerSample: Number(densityStepMax.toFixed(3)), animationFrames: samples.at(-1).frames, particleRange: [Math.min(...samples.map(s => s.particles)), Math.max(...samples.map(s => s.particles))], scriptCpuSeconds: Number((finalMetrics.scriptSeconds - samples[0].metrics.scriptSeconds).toFixed(2)), peakHeapMiB: Number((Math.max(...samples.map(s => s.metrics.heapBytes)) / 1048576).toFixed(1)), video: videoPath, samples });
    }
  } finally {
    await browser.close();
  }
  const report = { viewport: "430×900 Chromium emulated mobile", dataSource: "synthetic API", durationPerModeSeconds: runDuration / 1000, results };
  fs.writeFileSync(path.join(evidenceDir, "weather-report.json"), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify({ ...report, results: results.map(({ samples, ...result }) => result), reportPath: path.join(evidenceDir, "weather-report.json") }, null, 2) + "\n");
})().catch(error => { console.error(error); process.exitCode = 1; });
