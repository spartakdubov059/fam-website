const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const app = fs.readFileSync(require.resolve('../../fam-holiday.js'), 'utf8');
const css = fs.readFileSync(require.resolve('../../fam-holiday.css'), 'utf8');
const html = fs.readFileSync(require.resolve('../../index.html'), 'utf8');

test('winter scene no longer computes or renders accumulated snowbanks', () => {
  assert.doesNotMatch(app, /accumulation|paintBank|snowLevels|ensureBankCanvas/);
  assert.doesNotMatch(css, /fam-holiday-snowbank/);
  assert.match(app, /sparkCanvas = snowCanvas/);
  assert.match(app, /sparkContext = snowContext/);
});

test('mobile decorative canvas is capped at 24 fps and animations stop in hidden tabs', () => {
  assert.match(app, /window\.innerWidth <= 767 \? 1000 \/ 24/);
  assert.match(app, /document\.hidden/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /prefers-reduced-motion/);
  assert.match(html, /prefers-reduced-motion: reduce/);
});

test('carousel pause is a persistent settings option, not a banner control', () => {
  assert.doesNotMatch(html, /data-carousel-toggle/);
  assert.doesNotMatch(html, /hero-carousel-controls|data-pulse-scroll/);
  assert.match(html, /function startHeroTimer/);
  assert.match(html, /heroAutoplayPauseSetting/);
  assert.match(html, /fam\.hero\.autoplay\.paused/);
  assert.match(html, /heroAutoplayPaused = heroUserPaused \|\| reducedMotionQuery\.matches/);
});

test('winter wishes are absent until the visitor opens the card and persist locally', () => {
  assert.match(app, /fam-countdown-expanded" hidden/);
  assert.match(app, /fam-winter-wish-\$\{mode\}/);
  assert.match(app, /localStorage\.setItem\(key, wish\)/);
  assert.match(app, /details\.textContent = ""/);
  assert.doesNotMatch(app, /countdownEl\.querySelector\("\.fam-countdown-expanded"\)\.textContent = .*copy\./);
});

test('literary banners keep only a quote and author and have no dark panel treatment', () => {
  assert.match(app, /copy\.append\(title\);\s*if \(desiredMode !== "evening"\) copy\.append\(detail\)/);
  assert.match(css, /body\.fam-holiday--evening \.fam-campaign-copy \{[^}]*background:transparent!important/);
  assert.match(css, /body\.fam-holiday--evening \.fam-campaign-copy span \{ display:none!important; \}/);
  assert.match(css, /body\.fam-winter-active #bannerCarousel > \.hero-slide\.hero-img:not\(\.hero-event-photo\)::after \{ animation:none; background:none; \}/);
});
