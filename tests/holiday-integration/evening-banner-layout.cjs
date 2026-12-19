const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const baseUrl = process.env.FAM_PREVIEW_URL || "http://127.0.0.1:3000";
const evidenceDir = process.env.FAM_EVIDENCE_DIR || path.join(os.tmpdir(), "fam-evening-banner-layout");
const viewports = [360, 390, 768, 1024, 1440];

(async () => {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const results = [];
  try {
    for (const width of viewports) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.route("**/__fam-synthetic/**", route => {
        const request = route.request();
        const url = new URL(request.url());
        const auth = url.pathname.includes("/auth/v1/");
        return route.fulfill({ status: auth ? 401 : 200, contentType: "application/json", body: auth ? '{"message":"synthetic guest"}' : "[]", headers: { "access-control-allow-origin": "*" } });
      });
      await page.goto(`${baseUrl}/?fam-preview=sandbox&fam-holiday=evening`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => document.body.classList.contains("fam-holiday--evening"));
      const slides = page.locator("#bannerCarousel > .hero-slide.hero-img");
      await page.waitForFunction(() => document.querySelectorAll("#bannerCarousel > .hero-slide.hero-img").length >= 11);
      assert.equal(await slides.count(), 11, `expected all 11 live firm banners at ${width}px`);

      for (let index = 0; index < 11; index++) {
        const slide = slides.nth(index);
        await slide.evaluate(el => el.scrollIntoView({ block: "nearest", inline: "start", behavior: "instant" }));
        await page.waitForFunction((i) => {
          const slide = document.querySelectorAll("#bannerCarousel > .hero-slide.hero-img")[i];
          return slide?.querySelector("img")?.dataset.famCampaignRendered === "evening" && slide.querySelector(".fam-campaign-copy small");
        }, index, { timeout: 8000 });
        // A selected source may still be awaiting native lazy loading. Measure decoded pixels.
        // Force this audited image to load before decoding; scrollIntoView
        // alone does not guarantee Chromium has started a lazy image request.
        // Require the exact seasonal source, not a placeholder/fallback.
        const image = slide.locator(":scope > img:not(.fam-holiday-banner-art)");
        await image.evaluate(img => { img.loading = "eager"; });
        const expectedSource = await image.getAttribute("src");
        assert.match(expectedSource, /\/campaign\/evening-banner-(?:original|clean)-[1-6]\.webp$/, "wrong seasonal artwork");
        try {
          await page.waitForFunction(({ index, expectedSource }) => {
            const img = document.querySelectorAll("#bannerCarousel > .hero-slide.hero-img")[index]?.querySelector(":scope > img:not(.fam-holiday-banner-art)");
            return img?.getAttribute("src") === expectedSource && img.complete && img.naturalWidth > 0;
          }, { index, expectedSource }, { timeout: 10000 });
          await image.evaluate(async (img, source) => {
            await img.decode();
            if (img.getAttribute("src") !== source || !img.naturalWidth || !img.naturalHeight) throw new Error("Seasonal artwork changed or did not decode");
          }, expectedSource);
        } catch (error) {
          const diagnostic = await image.evaluate(img => ({ src: img.getAttribute("src"), currentSrc: img.currentSrc, complete: img.complete, width: img.naturalWidth, height: img.naturalHeight, loading: img.loading }));
          throw new Error(`Banner decode at ${width}px, slide ${index + 1}: ${JSON.stringify(diagnostic)}`, { cause: error });
        }
        const measured = await slide.evaluate((el) => {
          const img = el.querySelector(":scope > img:not(.fam-holiday-banner-art)");
          const quote = el.querySelector(":scope > .fam-campaign-copy strong");
          const author = quote?.querySelector("small");
          const imageBox = img.getBoundingClientRect();
          const slideBox = el.getBoundingClientRect();
          const scale = Math.min(imageBox.width / img.naturalWidth, imageBox.height / img.naturalHeight);
          const art = {
            left: imageBox.left + (imageBox.width - img.naturalWidth * scale) / 2,
            top: imageBox.top + (imageBox.height - img.naturalHeight * scale) / 2,
            right: imageBox.left + (imageBox.width + img.naturalWidth * scale) / 2,
            bottom: imageBox.top + (imageBox.height + img.naturalHeight * scale) / 2,
          };
          const textNode = quote?.firstChild;
          const range = document.createRange();
          if (textNode) range.selectNodeContents(textNode);
          const textRects = [...range.getClientRects()].map(r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
          const authorBox = author?.getBoundingClientRect();
          const within = box => box && box.left >= art.left - 2 && box.right <= art.right + 2 && box.top >= art.top - 2 && box.bottom <= art.bottom + 2;
          return {
            name: img.getAttribute("src"),
            quote: textNode?.textContent?.trim(),
            author: author?.textContent?.trim(),
            slide: { left: slideBox.left, right: slideBox.right, top: slideBox.top, bottom: slideBox.bottom },
            art,
            textRects,
            authorBox: authorBox && { left: authorBox.left, right: authorBox.right, top: authorBox.top, bottom: authorBox.bottom },
            quoteFont: getComputedStyle(quote).fontSize,
            objectFit: getComputedStyle(img).objectFit,
            authorOpacity: getComputedStyle(author).opacity,
            textInsideArt: textRects.length > 0 && textRects.every(within),
            authorInsideArt: within(authorBox),
          };
        });
        assert.ok(measured.quote && measured.author, `${width}px banner ${index + 1}: poem or author missing`);
        assert.ok(measured.textInsideArt, `${width}px banner ${index + 1}: poem clipped or outside the image frame: ${JSON.stringify(measured)}`);
        assert.ok(measured.authorInsideArt, `${width}px banner ${index + 1}: author clipped or outside the image frame: ${JSON.stringify(measured)}`);
        assert.ok(Number(measured.authorOpacity) >= .9, `${width}px banner ${index + 1}: author too faint`);
        results.push({ width, index: index + 1, image: path.basename(measured.name), quote: measured.quote.replaceAll("\n", " / "), author: measured.author, font: measured.quoteFont, objectFit: measured.objectFit });
        if ([0, 5, 10].includes(index)) await slide.screenshot({ path: path.join(evidenceDir, `evening-${width}-${String(index + 1).padStart(2, "0")}.png`) });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  process.stdout.write(JSON.stringify({ banners: 11, widths: viewports, measuredLayouts: results.length, screenshots: evidenceDir, result: "all poem text and authors stayed inside the original 16:9 art frame" }, null, 2) + "\n");
})().catch(error => { console.error(error); process.exitCode = 1; });
