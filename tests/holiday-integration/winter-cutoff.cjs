// Run against a locally served Pages artifact. Never allow a live backend.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const origin = new URL(process.env.FAM_PREVIEW_URL || "http://127.0.0.1:3214");
assert.ok(["localhost","127.0.0.1"].includes(origin.hostname));

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || "/usr/bin/chromium"});
  try {
    for (const emergency of [false,true]) {
      const page = await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
      await page.route("**/*",route=>{
        const url=new URL(route.request().url());
        if (url.origin===origin.origin) return route.continue();
        if (url.href==="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0" && process.env.FAM_SDK_PATH) {
          return route.fulfill({path:process.env.FAM_SDK_PATH,contentType:"application/javascript",headers:{"Access-Control-Allow-Origin":"*"}});
        }
        return route.abort();
      });
      await page.clock.install({time:new Date("2027-01-31T20:59:10Z")});
      await page.clock.pauseAt(new Date("2027-01-31T20:59:50Z"));
      if (emergency) await page.addInitScript(()=>{
        window.FAMHolidayConfig={enabled:true,emergencyOff:true,defaultConcept:"soviet"};
      });
      await page.goto(origin.href+"?fam-preview=sandbox&fam-demo=1");
      await page.clock.runFor(250);
      assert.equal(await page.evaluate(()=>FAMHoliday.getMode()),emergency?"off":"fairytale");
      assert.equal(await page.locator(".fam-holiday-demo").count(),0);
      assert.equal(await page.locator("#bannerCarousel > .fam-holiday-mode-banner:first-child").count(),emergency?0:1);
      await page.evaluate(()=>sessionStorage.setItem("test","same"));
      await page.clock.fastForward(9751);
      assert.equal(await page.evaluate(()=>FAMHoliday.getMode()),"off");
      assert.equal(await page.locator(".fam-holiday-mode-banner,.winter-festoon,.fam-optical-lens,.fam-ambient-world,.fam-holiday-overlay").count(),0);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("test")),"same");
      assert.match(await page.locator(".logo-mark .volna-symbol").evaluate(el=>getComputedStyle(el).backgroundImage),/permanent.webp/);
      console.log({emergency,cutoff:true});
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
