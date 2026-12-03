import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const frontend = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const robots = readFileSync(new URL("../../robots.txt", import.meta.url), "utf8");
const sitemap = readFileSync(new URL("../../sitemap.xml", import.meta.url), "utf8");

test("the homepage has one semantic H1 and a continuous heading hierarchy", () => {
  assert.equal((frontend.match(/<h1\b/gi) || []).length, 1);
  assert.doesNotMatch(frontend, /<h[56]\b/i);
  assert.ok(frontend.includes('<h1 class="hero-script">ÐÐ° Ð²Ð¾Ð»Ð½Ðµ Ð»Ð¸Ñ†ÐµÑ</h1>'));
});

test("interactive controls have a visible keyboard focus treatment and honor reduced motion", () => {
  assert.ok(frontend.includes(":focus-visible"));
  assert.ok(frontend.includes("@media (prefers-reduced-motion: reduce)"));
});

test("banner images accept English or Russian artwork labels and fail safely", () => {
  assert.doesNotMatch(frontend, /\sonerror\s*=/i);
  assert.ok(frontend.includes('querySelectorAll(".hero-img img")'));
  assert.ok(frontend.includes('src="${src}.jpg" width="1200" height="675"') || frontend.includes('src="${src}.webp" width="1200" height="675"'));
  assert.ok(frontend.includes('alt="${alt}"'), "alt text is present without requiring a specific language");
  assert.ok(frontend.includes('addEventListener("error"'));
});

test("Supabase SDK is pinned to the tested stable release and external font deyöÚ$z{-®éÜj×Ì…¹É…Ý±•Èµ•Ñ…‘…Ñ„…É”½µÁ±•Ñ”™½ÈÑ¡”ÁÕ‰±¥Œ¡½µ•Á…”ˆ°€ ¤€ôøì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ¹…µ”ô‰É½‰½ÑÌˆ½¹Ñ•¹Ðô‰¥¹‘•à±™½±±½Üœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ¹…µ”ô‰Ñ¡•µ”µ½±½Èˆœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ÁÉ½Á•ÉÑäô‰½œé±½…±”ˆ½¹Ñ•¹Ðô‰ÉÕ}ITˆœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ¹…µ”ô‰ÑÝ¥ÑÑ•Èé¥µ…”ˆœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ÁÉ½Á•ÉÑäô‰½œé¥µ…”éÑåÁ”ˆ½¹Ñ•¹Ðô‰¥µ…”½©Á•œˆœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ÁÉ½Á•ÉÑäô‰½œé¥µ…”éÝ¥‘Ñ ˆ½¹Ñ•¹ÐôˆÄÈÀÀˆœ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ÁÉ½Á•ÉÑäô‰½œé¥µ…”é¡•¥¡Ðˆ½¹Ñ•¹ÐôˆØÜÔˆœ¤¤ì(€½¹ÍÐ…Ñ¥Ù•=É¥¥¸€ô€‰¡ÑÑÁÌè¼½ÍÁ…ÉÑ…­‘Õ‰½ØÀÔä¹¥Ñ¡Õˆ¹¥¼½™…´µÝ•‰Í¥Ñ”¼ˆì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì¡€‘í…Ñ¥Ù•=É¥¥¹õ‰…¹¹•È´Ä¹©Á€¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì¡É•°ô‰…¹½¹¥…°ˆ¡É•˜ôˆ‘í…Ñ¥Ù•=É¥¥¹ô‰€¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì¡ÁÉ½Á•ÉÑäô‰½œéÕÉ°ˆ½¹Ñ•¹Ðôˆ‘í…Ñ¥Ù•=É¥¥¹ô‰€¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ‰•µ…¥±I•‘¥É•ÑQ¼è™…µM¥¹ÕÁI•‘¥É•ÑUÉ° ¤ˆ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡É½‰½ÑÌ¹¥¹±Õ‘•Ì¡M¥Ñ•µ…Àè€‘í…Ñ¥Ù•=É¥¥¹õÍ¥Ñ•µ…À¹áµ±€¤¤ì(€…ÍÍ•ÉÐ¹½¬¡Í¥Ñ•µ…À¹¥¹±Õ‘•Ì¡€ñ±½Œø‘í…Ñ¥Ù•=É¥¥¹ôð½±½Œù€¤¤ì)ô¤ì()Ñ•ÍÐ ‰Ñ¡”Á¡½Ñ¼™½É´‘½•Ì¹½Ð±…¥´µ½‘•É…Ñ¥½¸¥Ì‘¥Í…‰±•ˆ°€ ¤€ôøì(€…ÍÍ•ÉÐ¹½¬ …™É½¹Ñ•¹¹¥¹±Õ‘•Ì ‹BCBËFBûBóBÃFBãFB×FBëBÃF<ƒBÿFBûBËB×FBëBÀƒFBûBÓB×FBÛBãBóBûBÏBøƒFBûFBøƒBÿBûBëBÀƒB÷BÔƒBËF/BÿBûBïB÷F?B×FFF<ˆ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ‹B“BûFBøƒBÿBûF?BËBãFFF<ƒBÿBûFBïBÔƒBÿFBûBËB×FBëBà¸ˆ¤¤ì(€…ÍÍ•ÉÐ¹½¬¡™É½¹Ñ•¹¹¥¹±Õ‘•Ì ‹BwBÔƒBßBÃBÏFFBÛBÃBçFBÔƒBïBãFBÀ°ƒBÓBûBëFBóB×B÷FF,°ƒBÿFBûBÿFFBëBÀƒBàƒBëBûB÷FBÃBëFF,¸ˆ¤¤ì)ô¤ì