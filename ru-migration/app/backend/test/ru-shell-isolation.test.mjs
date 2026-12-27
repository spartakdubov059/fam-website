import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const html = await readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
const bootstrap = await readFile(new URL('../../web/shell-bootstrap.js', import.meta.url), 'utf8');
const shellCss = await readFile(new URL('../../web/shell.css', import.meta.url), 'utf8');
const boardCss = await readFile(new URL('../../web/public-board.css', import.meta.url), 'utf8');
const originalHtml = shellCss.match(/\/\* BEGIN PINNED SOURCE STYLE \*\/\n([\s\S]*?)\n\/\* END PINNED SOURCE STYLE \*\//)?.[1];
const shell = `${html}\n${bootstrap}\n${shellCss}`;

function keyframes(text) {
  const found = new Map();
  const pattern = /@keyframes\s+([\w-]+)\s*\{/g;
  let match;
  while ((match = pattern.exec(text))) {
    let cursor = pattern.lastIndex;
    let depth = 1;
    while (cursor < text.length && depth > 0) {
      if (text[cursor] === '{') depth += 1;
      else if (text[cursor] === '}') depth -= 1;
      cursor += 1;
    }
    assert.equal(depth, 0, `unclosed @keyframes ${match[1]}`);
    found.set(match[1], text.slice(pattern.lastIndex, cursor - 1).replace(/\s+/g, ' ').trim());
    pattern.lastIndex = cursor;
  }
  return found;
}

test('Russian shell has no dormant direct Supabase client path', () => {
  assert.doesNotMatch(shell, /window\.supabase|supabase\.createClient|\bsb\.(?:from|auth|functions|storage)\b/);
  assert.doesNotMatch(shell, /supabase/i, 'the isolated Russian frontend has no Supabase code or stale diagnostics');
  assert.doesNotMatch(shell, /<script\b[^>]*\bsrc=["']https?:/i);
  assert.match(bootstrap, /fetch\(["']\/api\/v1\/site-errors["']/);
});

test('Russian shell loads its user flows only from same-origin modules', () => {
  for (const path of [
    '/public-board.js',
    '/messages.js',
    '/notifications.js',
    '/listing-submit.js',
    '/category-hints.js',
    '/description-helper.js',
    '/listing-moderation.js',
    '/avatar-workflow.js',
    '/profile-settings.js',
    '/navigation.js',
    '/hero-carousel.js',
    '/idea-history.js',
    '/account-workflow.js',
    '/pulse.js',
  ]) {
    assert.ok(shell.includes(path), `missing local module ${path}`);
  }
  assert.match(shell, /Войти через Яндекс ID/);
  assert.match(bootstrap, /class="logo-title">Волна</);
  assert.match(bootstrap, /class="volna-symbol"/);
  assert.match(bootstrap, /class="hero-slide hero-brand"/);
  assert.match(bootstrap, /class="cat-tiles"/);
  assert.match(html, /<script src="\/shell-bootstrap\.js"><\/script>/);
  assert.doesNotMatch(html, /<script\s*>[\s\S]*?<\/script>/i);
  assert.match(html, /<link rel="stylesheet" href="\/shell\.css">/);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.match(bootstrap, /document\.body\.innerHTML\s*=/);
  assert.match(bootstrap, /id="ruIdeaHistory"/);
  assert.match(bootstrap, /id="bannerCarousel"/);
  assert.match(bootstrap, /id="ruTabbar"/);
  assert.match(bootstrap, /id="ruAfishaFeed"[\s\S]*id="ruPulse"[\s\S]*id="publicListings"/);
  assert.match(bootstrap, /data-ru-category="Мероприятия"/);
});

test('Russian shell uses the Волна hero collection and retains the earlier local banner set', async () => {
  const bannerPaths = [...bootstrap.matchAll(/src="\/assets\/(volna-banner-\d+\.jpg)"/g)].map(match => match[1]);
  assert.deepEqual(bannerPaths, [1,2,3,4,5,6,7,8,10,11,12].map(n => `volna-banner-${String(n).padStart(2, '0')}.jpg`));
  for (const banner of bannerPaths) {
    const bytes = await readFile(new URL(`../../web/assets/${banner}`, import.meta.url));
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff');
    assert.ok(bytes.length > 10_000 && bytes.length < 1_000_000);
  }
  for (const banner of Array.from({ length: 12 }, (_, index) => `banner-${index + 1}.webp`)) {
    const bytes = await readFile(new URL(`../../web/assets/${banner}`, import.meta.url));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', `${banner} must be a local RIFF image`);
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', `${banner} must be WebP`);
    assert.ok(bytes.length > 10_000 && bytes.length < 500_000, `${banner} must be a complete, bounded image`);
  }
  assert.match(shellCss, /#bannerCarousel\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(shellCss, /#bannerCarousel > \.hero-slide\.hero-img > img\s*\{[^}]*object-fit:\s*cover/s);
  assert.match(bootstrap, /ru-promo-create[\s\S]*ru-promo-things[\s\S]*ru-promo-safety[\s\S]*ru-promo-study/);
  assert.match(bootstrap, /ru-promo-create[^\n]*Размести объявление[^\n]*бесплатно!/);
  assert.match(bootstrap, /ru-promo-safety[^\n]*>🤖<[^\n]*Проверка публикаций[^\n]*Автофильтр спама и личных данных/);
});

test('Russian shell preserves every original animation keyframe exactly', () => {
  assert.ok(originalHtml, 'pinned source stylesheet required');
  const original = keyframes(originalHtml);
  const russian = keyframes(`${shellCss}\n${boardCss}`);
  assert.ok(original.size > 0, 'original animation inventory must not be empty');
  assert.equal(russian.get('volnaCatchlight'), '0%, 74% { background-position: 100% 0; } 100% { background-position: 0 0; }');
  russian.delete('volnaCatchlight');
  // The main site defines this animation in fam-holiday.css, outside index.html.
  assert.equal(russian.get('winterPickerIn'), 'from { opacity: 0; transform: translateY(-5px) scale(.98); } to { opacity: 1; transform: none; }');
  russian.delete('winterPickerIn');
  // The original seasonal stylesheet defines these outside index.html.
  assert.equal(russian.get('famLetterReveal'), 'from { opacity: .2; } to { opacity: 1; }');
  assert.equal(russian.get('famLetterDrift'), 'from { opacity: .25; transform: translateY(5px); } to { opacity: 1; transform: translateY(0); }');
  russian.delete('famLetterReveal');
  russian.delete('famLetterDrift');
  assert.deepEqual([...russian.entries()].sort(([a], [b]) => a.localeCompare(b)),
    [...original.entries()].sort(([a], [b]) => a.localeCompare(b)));
});

test('seasonal brand materials are local, bounded WebP images', async () => {
  for (const mode of ['fairytale', 'soviet', 'evening']) {
    assert.match(shellCss, new RegExp(`volna-${mode}\\.webp`));
    const bytes = await readFile(new URL(`../../web/assets/volna-${mode}.webp`, import.meta.url));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.ok(bytes.length > 10_000 && bytes.length < 100_000);
  }
});

test('social preview declares the Волна JPEG banner format', () => {
  assert.match(html, /<meta property="og:image" content="\/assets\/volna-banner-01\.jpg">/);
  assert.match(html, /<meta property="og:image:type" content="image\/jpeg">/);
  assert.match(html, /<meta name="twitter:image" content="\/assets\/volna-banner-01\.jpg">/);
});
