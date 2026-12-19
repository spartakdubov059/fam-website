import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const sourceHtml = await readFile(resolve(process.cwd(), "index.html"), "utf8");
const priceFormatter = await readFile(resolve(process.cwd(), "price-format.js"), "utf8");
let html = sourceHtml.replace('<script src="price-format.js"></script>', `<script>${priceFormatter}</script>`);
assert.notEqual(html, sourceHtml, "price formatter must be included in the browser audit page");
const priceFormatterHash = `sha256-${createHash("sha256").update(priceFormatter).digest("base64")}`;
html = html.replace(
  /(http-equiv="Content-Security-Policy" content="[^"]*script-src )/,
  `$1'${priceFormatterHash}' `
);
assert.ok(html.includes(priceFormatterHash), "injected price formatter must be authorized by its exact CSP hash");

const authNetwork = await readFile(resolve(process.cwd(), "fam-auth-network.js"), "utf8");
const authScript = '<script src="./fam-auth-network.js"></script>';
assert.ok(html.includes(authScript), "Auth transport script must be present in the real entrypoint");
html = html.replace(authScript, `<script>${authNetwork}</script>`);
const authNetworkHash = `sha256-${createHash("sha256").update(authNetwork).digest("base64")}`;
html = html.replace(
  /(http-equiv="Content-Security-Policy" content="[^"]*script-src )/,
  `$1'${authNetworkHash}' `
);
assert.ok(html.includes(authNetworkHash), "injected Auth transport must be authorized by its exact CSP hash");

const listing = {
  id: "e65ad519-bcb1-4b6b-8514-5e1b2b82a1e9",
  user_id: "f5a84e7c-75ea-4b5c-94e4-2e3f9a8d5a1b",
  title: "Тестовый VR-шлем",
  description: "Полное тестовое описание VR-шлема. В нём есть важные подробности, которые должны полностью отображаться в отдельном окне объявления.",
  category: "Вещи",
  price_text: "10 000 ₽",
  created_at: "2026-11-12T12:00:00.000Z",
  status: "active",
  moderation_status: "approved",
  photo_status: "pending",
  image_url: null,
  is_event: false
};
const approvedListing = {
  id: "8b07e0b4-4fd3-4a95-9715-7cdac57d22b1",
  user_id: "f5a84e7c-75ea-4b5c-94e4-2e3f9a8d5a1b",
  title: "Тестовое объявление с фото",
  description: "Проверка показа изображения после успешной модерации.",
  category: "Вещи",
  price_text: "5 000 ₽",
  created_at: "2026-11-12T11:00:00.000Z",
  status: "active",
  moderation_status: "approved",
  photo_status: "approved",
  image_url: "https://tfacqpljrvfpcrhdovbu.supabase.co/storage/v1/object/public/listings-images/listing_8b07e0b4-4fd3-4a95-9715-7cdac57d22b1_f5a84e7c-75ea-4b5c-94e4-2e3f9a8d5a1b.jpg",
  is_event: false
};

const sdkMock = `
window.supabase = {
  createClient: function () {
    function query(table) {
      const result = {
        select: function () { return result; },
        eq: function () { return result; },
        or: function () { return result; },
        order: function () { return result; },
        limit: function () { return result; },
        range: function () { return result; },
        in: function () { return result; },
        gte: function () { return result; },
        lte: function () { return result; },
        maybeSingle: async function () {
          return { data: table === "profiles" ? {
            id: "f5a84e7c-75ea-4b5c-94e4-2e3f9a8d5a1b",
            role: "student", school_id: "lyceum_3", person_type: "student",
            first_name: "Тест", last_name: "Ученик", class_name: "9А",
            avatar_url: null, staff_verification_status: "not_required"
          } : null, error: null };
        },
        then: function (resolve, reject) {
          const data = table === "listings" ? [${JSON.stringify(listing)}, ${JSON.stringify(approvedListing)}] : [];
          return Promise.resolve({ data: data, error: null }).then(resolve, reject);
        }
      };
      return result;
    }
    return {
      auth: {
        getSession: async function () { return { data: { session: window.__famAuditGuest ? null : {
          user: { id: "f5a84e7c-75ea-4b5c-94e4-2e3f9a8d5a1b", email: "test@example.invalid" }
        } }, error: null }; }
      },
      functions: { invoke: async function () { return { data: { ok: true, role: "student", request: null }, error: null }; } },
      rpc: async function () { return { data: { announcements: [], polls: [] }, error: null }; },
      storage: { from: function (bucket) { return { createSignedUrls: async function (paths) {
        return { data: paths.map(path => ({ signedUrl: "https://tfacqpljrvfpcrhdovbu.supabase.co/storage/v1/object/sign/" + bucket + "/" + encodeURIComponent(path) + "?token=test" })), error: null };
      } }; } },
      from: query
    };
  }
};
`;

function withSdkMockIntegrity(source, mock) {
  const hash = `sha384-${createHash("sha384").update(mock).digest("base64")}`;
  const withIntegrity = source.replace(
    /(<script id="famSupabaseSdk" src="[^"]+") integrity="[^"]+"/,
    `$1 integrity="${hash}"`
  );
  const withPolicy = withIntegrity.replace(
    /(http-equiv="Content-Security-Policy" content="[^"]*script-src )/,
    `$1'${hash}' `
  );
  assert.ok(withPolicy.includes(hash), "mock Supabase SDK must use matching SRI and CSP hashes");
  return withPolicy;
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 360, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const pageErrors = [];
page.on("pageerror", error => pageErrors.push(error.message));
const fulfillSupabaseRequest = route => {
  if (new URL(route.request().url()).pathname.includes("/storage/v1/object/sign/")) {
    return route.fulfill({ status: 200, contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64") });
  }
  return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
};
await page.addInitScript(() => {
  window.__helperFetchCalls = 0;
  const originalFetch = window.fetch.bind(window);
  window.fetch = (...args) => {
    window.__helperFetchCalls += 1;
    return originalFetch(...args);
  };
});
await page.route("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0", route =>
  route.fulfill({ status: 200, contentType: "application/javascript", body: sdkMock })
);
await page.route("https://tfacqpljrvfpcrhdovbu.supabase.co/**", fulfillSupabaseRequest);

try {
  // Keep a separate signed-out scenario: anonymous visitors must not see
  // school listings. The detailed responsive card audit uses a signed-in mock.
  const guestPage = await browser.newPage({ viewport: { width: 360, height: 844 } });
  const guestPageErrors = [];
  guestPage.on("pageerror", error => guestPageErrors.push(error.message));
  await guestPage.addInitScript(() => { window.__famAuditGuest = true; });
  // setContent() does not guarantee init scripts are replayed. Fix the
  // anonymous SDK fixture itself instead of relying on a window flag.
  const guestSdkMock = sdkMock.replace("window.__famAuditGuest ? null", "true ? null");
  assert.notEqual(guestSdkMock, sdkMock, "guest auth mock must be substituted");
  await guestPage.route("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0", route =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: guestSdkMock })
  );
  await guestPage.route("https://tfacqpljrvfpcrhdovbu.supabase.co/**", fulfillSupabaseRequest);
  await guestPage.setContent(withSdkMockIntegrity(html, guestSdkMock), { waitUntil: "domcontentloaded" });
  await guestPage.locator('#listingsGrid [data-action="open-auth"]').waitFor({ state: "visible", timeout: 10000 });
  assert.equal(await guestPage.locator("#listingsGrid .l-card").count(), 0, "guest must not see school listings");
  assert.deepEqual(guestPageErrors, [], "guest board must not trigger JavaScript errors");
  await guestPage.close();

  await page.setContent(withSdkMockIntegrity(html, sdkMock), { waitUntil: "domcontentloaded" });
  await page.locator("#listingsGrid .l-card").first().waitFor({ state: "visible", timeout: 10000 });
  assert.equal(
    await page.locator("#listingsGrid .l-card").first().locator(".l-price").textContent(),
    "10 000 ₽",
    "listing card must display the price in rubles"
  );

  // Verify local category hints and the description editor using real form controls.
  await page.evaluate(() => window.openModal("listingModal"));
  await page.locator("#lPrice").fill("1500");
  assert.equal(
    await page.locator("#pricePreview").textContent(),
    "На сайте будет отображаться: 1 500 ₽",
    "listing form must preview numeric prices in rubles"
  );
  await page.locator("#lPrice").fill("");
  assert.equal(await page.locator("#lTitle").getAttribute("maxlength"), "80", "title limit must match the server's 80-character limit");
  assert.ok(await page.locator('#lCat option[value="Творчество"]').count(), "creativity category must be available in the listing form");

  const categoryHintResults = [];
  const checkHint = async ({ title, description = "", currentCategory = "Вещи", expectedCategory = null, shouldSelect = false }) => {
    await page.locator("#lCat").selectOption(currentCategory);
    await page.locator("#lTitle").fill(title);
    await page.locator("#lDesc").fill(description);
    await page.waitForTimeout(300);
    const hintButtons = page.locator("#aiHints [data-action='select-hint-category']");
    const count = await hintButtons.count();
    const hintText = await page.locator("#aiHints").textContent();

    if (expectedCategory && expectedCategory === currentCategory) {
      assert.equal(count, 0, `already-selected category should not show a selection button for "${title}"`);
      assert.ok(hintText && hintText.includes(expectedCategory), `selected category confirmation missing for "${title}": ${hintText}`);
    } else if (expectedCategory) {
      const selectedButton = hintButtons.filter({ hasText: expectedCategory });
      assert.equal(await selectedButton.count(), 1, `category suggestion missing for "${title}"`);
      if (shouldSelect) {
        await selectedButton.click();
        assert.equal(await page.locator("#lCat").inputValue(), expectedCategory, "suggested category must be selectable");
      }
    } else {
      assert.equal(count, 0, `unexpected category suggestion for "${title}"`);
    }
    categoryHintResults.push({ title, suggestion: expectedCategory || null, selected: shouldSelect });
  };

  await checkHint({ title: "VR-шлем Meta Quest 3", expectedCategory: "Вещи" });
  await checkHint({ title: "Продам VR-шлем Meta Quest 3", currentCategory: "Услуги", expectedCategory: "Вещи", shouldSelect: true });
  await checkHint({ title: "Репетитор по английскому", currentCategory: "Вещи", expectedCategory: "Услуги", shouldSelect: true });
  await checkHint({ title: "Подготовка к ОГЭ по математике", currentCategory: "Вещи", expectedCategory: "Учёба", shouldSelect: true });
  await checkHint({ title: "Нарисую логотип для школьного проекта", currentCategory: "Вещи", expectedCategory: "Творчество", shouldSelect: true });
  await page.locator("#evOption").evaluate(node => { node.style.display = "block"; });
  await checkHint({ title: "Квиз по робототехнике", currentCategory: "Вещи", expectedCategory: "Мероприятия", shouldSelect: true });
  await page.locator("#evOption").evaluate(node => { node.style.display = "none"; });
  await checkHint({ title: "Квиз по робототехнике", currentCategory: "Вещи", expectedCategory: null });
  await checkHint({ title: "Конспект по физике", currentCategory: "Вещи", expectedCategory: "Учёба", shouldSelect: true });
  await checkHint({ title: "Люблю объяснять сложные темы", description: "Подготовка к контрольной по алгебре", currentCategory: "Вещи", expectedCategory: "Учёба" });
  await checkHint({ title: "Необычная идея для вечера", expectedCategory: null });
  await checkHint({ title: "Продам картину ручной работы", currentCategory: "Творчество", expectedCategory: "Вещи" });

  // The local editor formats an existing description and displays category-specific missing details.
  // When no description exists, it creates an editable template with placeholders.
  await page.locator("#lCat").selectOption("Вещи");
  await page.locator("#lTitle").fill("VR-шлем Meta Quest 3");
  await page.locator("#lDesc").fill("");
  const helperFetchesBefore = await page.evaluate(() => window.__helperFetchCalls);
  await page.locator('[data-action="open-description-helper"]').click();
  assert.equal(await page.locator("#descriptionHelperPanel").isVisible(), true, "description helper panel must open");
  let draft = await page.locator("#descriptionHelperDraft").inputValue();
  assert.ok(draft.includes("VR-шлем Meta Quest 3"), "template must use the entered title");
  assert.ok(draft.includes("Состояние: [укажите реальное состояние]"), "item template must ask for real condition");
  assert.ok((await page.locator("#descriptionHelperSuggestions").textContent()).includes("комплектацию"), "helper must show missing item details");
  await page.locator('[data-action="apply-description-draft"]').click();
  let inserted = await page.locator("#lDesc").inputValue();
  assert.ok(inserted.includes("VR-шлем Meta Quest 3") && inserted.includes("Комплектация:"), "editable item template must be applied to the description");

  await page.locator("#lDesc").fill("   новый    VR-шлем ,   работает!!\n комплектация полная");
  await page.locator('[data-action="open-description-helper"]').click();
  draft = await page.locator("#descriptionHelperDraft").inputValue();
  assert.equal(draft, "Новый VR-шлем, работает!\nКомплектация полная.", "editor must fix spacing, punctuation and capitalization without inventing facts");
  await page.locator('[data-action="apply-description-draft"]').click();
  inserted = await page.locator("#lDesc").inputValue();
  assert.equal(inserted, draft, "apply action must use the reviewed editable draft");
  assert.ok((await page.locator("#descriptionHelperSuggestions").textContent()).includes("условия передачи"), "item helper should ask for relevant missing details");

  await page.locator("#lDesc").fill("");
  await page.locator("#lCat").selectOption("Учёба");
  await page.locator('[data-action="open-description-helper"]').click();
  draft = await page.locator("#descriptionHelperDraft").inputValue();
  assert.ok(draft.includes("Уровень:") && draft.includes("Формат:"), "study template must use study-specific prompts");

  await page.locator("#lCat").selectOption("Услуги");
  draft = await page.locator("#descriptionHelperDraft").inputValue();
  assert.ok(draft.includes("Что входит:"), "service template must update when category changes");

  await page.locator("#lCat").selectOption("Творчество");
  draft = await page.locator("#descriptionHelperDraft").inputValue();
  assert.ok(draft.includes("Что именно будет создано:"), "creativity template must be available");

  const helperFetchesAfter = await page.evaluate(() => window.__helperFetchCalls);
  assert.equal(helperFetchesAfter, helperFetchesBefore, "category hints and description editor must not call any API");
  await page.locator('[data-action="close-description-helper"]').click();
  await page.locator('[data-action="close-listing-modal"]').click();

  // Exercise the holiday responsive layout explicitly; this audit covers the seasonal state as well as the shared app.
  await page.evaluate(() => {
    document.body.classList.add("fam-holiday-enabled", "fam-holiday--fairytale");
    document.body.dataset.famHolidayMode = "fairytale";
  });

  // setContent() has no base URL, so relative artwork URLs intentionally fail.
  // Add a valid inline artwork fixture to test the real banner CSS geometry.
  await page.evaluate(() => {
    const stage = document.getElementById("bannerCarousel");
    if (!stage || stage.querySelector(".hero-img")) return;
    const slide = document.createElement("div");
    slide.className = "hero-slide hero-img";
    slide.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.width = 1200;
    img.height = 675;
    img.alt = "Тестовый баннер";
    img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675"></svg>');
    slide.appendChild(img);
    stage.appendChild(slide);
  });

  const widths = [
    { width: 360, height: 844, columns: 2 },
    { width: 360, height: 640, columns: 2 },
    { width: 375, height: 812, columns: 2 },
    { width: 375, height: 667, columns: 2 },
    { width: 390, height: 844, columns: 2 },
    { width: 430, height: 932, columns: 2 },
    { width: 667, height: 375, columns: 3 },
    { width: 844, height: 390, columns: 3 },
    { width: 768, height: 1024, columns: 3 },
    { width: 820, height: 1180, columns: 3 },
    { width: 834, height: 1112, columns: 3 },
    { width: 1024, height: 768, columns: 4 },
    { width: 1194, height: 834, columns: 4 },
    { width: 1366, height: 900, columns: 4 }
  ];

  for (const size of widths) {
    await page.setViewportSize({ width: size.width, height: size.height });
    const metrics = await page.evaluate(() => {
      const rect = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width, height: box.height };
      };
      const grid = document.querySelector("#listingsGrid");
      const button = document.querySelector(".l-details-btn");
      return {
        viewport: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        mainClientWidth: document.querySelector("main").clientWidth,
        mainScrollWidth: document.querySelector("main").scrollWidth,
        columns: grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 0,
        header: rect(".header-inner"),
        main: rect("main"),
        categories: rect(".cat-tiles"),
        search: rect(".search-pill"),
        grid: rect("#listingsGrid"),
        tabbar: rect(".tabbar"),
        card: rect(".l-card"),
        detailsButtonHeight: button ? button.getBoundingClientRect().height : 0
      };
    });

    assert.equal(metrics.viewport, size.width, "Chromium viewport must match the requested width");
    assert.ok(metrics.documentWidth <= size.width + 1, `document has horizontal overflow at ${size.width}px: ${metrics.documentWidth}px`);
    assert.ok(metrics.bodyWidth <= size.width + 1, `body has horizontal overflow at ${size.width}px: ${metrics.bodyWidth}px`);
    assert.ok(metrics.mainScrollWidth <= metrics.mainClientWidth + 1, `main content overflows horizontally at ${size.width}px`);
    assert.equal(metrics.columns, size.columns, `unexpected card column count at ${size.width}px`);

    // Photo artwork is authored at 16:9. It must fill the banner without
    // letterboxing, blurred top/bottom edges, or cropping on mobile devices.
    if (size.width <= 767) {
      const bannerMetrics = await page.locator("#bannerCarousel .hero-img").first().evaluate(slide => {
        const image = slide.querySelector("img");
        const box = slide.getBoundingClientRect();
        const photo = image.getBoundingClientRect();
        return {
          frameHeight: box.height,
          imageHeight: photo.height,
          frameWidth: box.width,
          imageWidth: photo.width,
          fit: getComputedStyle(image).objectFit,
          background: getComputedStyle(slide, "::before").content
        };
      });
      assert.ok(Math.abs(bannerMetrics.frameHeight - bannerMetrics.imageHeight) < 2, "banner has vertical bands at " + size.width);
      assert.ok(Math.abs(bannerMetrics.frameWidth - bannerMetrics.imageWidth) < 2, "banner has horizontal bands at " + size.width);
      assert.ok(Math.abs(bannerMetrics.frameWidth / bannerMetrics.frameHeight - 16 / 9) < .035, "banner aspect is wrong at " + size.width);
      assert.equal(bannerMetrics.fit, "cover", "mobile banner photo must fill its frame");
      assert.equal(bannerMetrics.background, "none", "old blurred banner background must be absent");
    }

    for (const [name, box] of Object.entries(metrics)) {
      if (!box || typeof box !== "object" || !("right" in box)) continue;
      assert.ok(box.left >= -1 && box.right <= size.width + 1, `${name} escapes viewport at ${size.width}px`);
    }
    assert.ok(metrics.detailsButtonHeight >= 40, `details button is too small at ${size.width}px`);

    await page.locator("#listingsGrid .l-card").first().locator(".l-details-btn").click();
    const modalMetrics = await page.locator("#listingDetailsModal").evaluate(node => {
      const box = node.querySelector(".listing-details-content").getBoundingClientRect();
      return { open: node.classList.contains("open"), left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    });
    assert.equal(modalMetrics.open, true, `details modal did not open at ${size.width}px`);
    assert.ok(modalMetrics.left >= -1 && modalMetrics.right <= size.width + 1, `details modal overflows horizontally at ${size.width}px`);
    assert.ok(modalMetrics.top >= -1 && modalMetrics.bottom <= size.height + 1, `details modal exceeds viewport at ${size.width}px`);

    const fullDescription = await page.locator("#listingDetailsBody .listing-detail-description").textContent();
    assert.equal(fullDescription, listing.description, "full description must be readable in the details dialog");
    const pendingPhotoText = await page.locator("#listingDetailsBody .listing-detail-photo-placeholder").textContent();
    assert.match(pendingPhotoText, /Фото проверяется/);
    await page.locator('[data-action="close-listing-details"]').click();

    const approvedCard = page.locator("#listingsGrid .l-card").nth(1);
    await approvedCard.locator(".l-details-btn").click();
    const approvedImage = await page.locator("#listingDetailsBody .listing-detail-image").evaluate(async img => {
      await img.decode();
      return { complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    });
    assert.equal(approvedImage.complete, true, "approved photo must finish loading in details");
    assert.ok(approvedImage.naturalWidth > 0 && approvedImage.naturalHeight > 0, "approved photo must have non-zero intrinsic dimensions");
    const approvedDescription = await page.locator("#listingDetailsBody .listing-detail-description").textContent();
    assert.equal(approvedDescription, approvedListing.description, "approved listing description must be rendered");
    await page.locator('[data-action="close-listing-details"]').click();

    const inspectSection = async (tab, section, visibleSelector) => {
      await page.locator(`.tab-btn[data-tab="${tab}"]`).click();
      await page.waitForTimeout(500);
      const state = await page.evaluate(({ sectionId, visibleId }) => {
        const active = document.getElementById(sectionId);
        const visible = document.querySelector(visibleId);
        const box = active?.getBoundingClientRect();
        return {
          active: !!active && !active.classList.contains("hidden"),
          visible: !!visible && getComputedStyle(visible).display !== "none",
          documentWidth: document.documentElement.scrollWidth,
          bodyWidth: document.body.scrollWidth,
          mainWidth: document.querySelector("main").clientWidth,
          mainScrollWidth: document.querySelector("main").scrollWidth,
          section: box ? { left: box.left, right: box.right, width: box.width } : null
        };
      }, { sectionId: section, visibleId: visibleSelector });
      assert.equal(state.active, true, `${tab} section is not active at ${size.width}px`);
      assert.equal(state.visible, true, `${tab} guest content is not visible at ${size.width}px`);
      assert.ok(state.documentWidth <= size.width + 1, `${tab} causes document overflow at ${size.width}px`);
      assert.ok(state.bodyWidth <= size.width + 1, `${tab} causes body overflow at ${size.width}px`);
      assert.ok(state.mainScrollWidth <= state.mainWidth + 1, `${tab} content overflows main at ${size.width}px`);
      assert.ok(state.section && state.section.left >= -1 && state.section.right <= size.width + 1, `${tab} escapes viewport at ${size.width}px`);
    };

    await inspectSection("favorites", "favoritesSection", "#favoritesEmpty");
    await inspectSection("profile", "profileSection", "#profileLoggedIn");
    await inspectSection("messages", "messagesSection", "#dialogsList");

    // Login and listing forms are checked without submitting or creating real records.
    await page.evaluate(() => window.openModal("authModal"));
    const authMetrics = await page.locator("#authModal .modal-content").evaluate(node => {
      const box = node.getBoundingClientRect();
      return { open: node.closest(".modal").classList.contains("open"), left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
    });
    assert.equal(authMetrics.open, true, `login modal did not open at ${size.width}px`);
    assert.ok(authMetrics.left >= -1 && authMetrics.right <= size.width + 1, `login modal overflows horizontally at ${size.width}px`);
    assert.ok(authMetrics.top >= -1 && authMetrics.bottom <= size.height + 1, `login modal exceeds viewport at ${size.width}px`);
    await page.locator('[data-action="close-auth-modal"]').click();

    await page.evaluate(() => window.openModal("listingModal"));
    const formMetrics = await page.locator("#listingModal .modal-content").evaluate(node => {
      const box = node.getBoundingClientRect();
      const controls = [...node.querySelectorAll(".form-control")].filter(el => el.getClientRects().length > 0).map(el => {
        const field = el.getBoundingClientRect();
        return { id: el.id, left: field.left, right: field.right, width: field.width };
      });
      return {
        open: node.closest(".modal").classList.contains("open"),
        left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width,
        controls
      };
    });
    assert.equal(formMetrics.open, true, `listing form did not open at ${size.width}px`);
    assert.ok(formMetrics.left >= -1 && formMetrics.right <= size.width + 1, `listing form overflows horizontally at ${size.width}px`);
    assert.ok(formMetrics.top >= -1 && formMetrics.bottom <= size.height + 1, `listing form exceeds viewport at ${size.width}px`);
    for (const control of formMetrics.controls) {
      assert.ok(control.left >= formMetrics.left - 1 && control.right <= formMetrics.right + 1, `listing form field ${control.id} escapes its modal at ${size.width}px: ${JSON.stringify(control)} modal=${JSON.stringify({left: formMetrics.left, right: formMetrics.right})}`);
    }
    await page.locator('[data-action="close-listing-modal"]').click();

    await page.locator('.tab-btn[data-tab="board"]').click();
    await page.waitForTimeout(500);

    console.log(JSON.stringify({
      width: size.width,
      height: size.height,
      columns: metrics.columns,
      documentWidth: metrics.documentWidth,
      cardWidth: Math.round(metrics.card?.width || 0),
      detailsModalWidth: Math.round(modalMetrics.width),
      authModalWidth: Math.round(authMetrics.width),
      listingFormWidth: Math.round(formMetrics.width),
      memberSections: "PASS",
      signedOutBoard: "PASS",
      approvedPhoto: "PASS",
      categoryHints: "PASS"
    }));
  }

  assert.deepEqual(pageErrors, [], "page must not throw JavaScript errors during viewport tests");
  console.log(`FAM responsive viewport audit: ${widths.length}/${widths.length} sizes passed (mobile, landscape, tablet and iPad). Category hint cases: ${categoryHintResults.length}/${categoryHintResults.length} passed.`);
} finally {
  await browser.close();
}
