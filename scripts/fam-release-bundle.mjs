import {
  copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync
} from "node:fs";
import { basename, join, resolve } from "node:path";

// Small, host-neutral list of the public app. Keep repository internals and
// preview-only student fixtures out of every production artifact.
export const CORE_FILES = Object.freeze([
  "index.html", "school-pulse.js", "school-pulse.css",
  "manifest.webmanifest", "volna-192.png", "volna-512.png", "volna-install.js", "volna-install.css",
  "volna-brand.css", "volna-mark.svg",
  "price-format.js", "supabase-cdn-fallback.js", "fam-auth-network.js",
  "fam-holiday.css", "fam-ambient-world.css", "fam-holiday-config.js",
  "fam-holiday.js", "fam-ambient-world.js", "holiday-preview/season-policy.js",
  "fam-domain-health.json", "robots.txt", "sitemap.xml",
  "tradelot-cd656f38020c27e8cd7b32546c7a0242.txt",
]);

const IMAGE_PATTERN = /^(?:banner-[a-z0-9-]+|volna-banner-\d{2})\.(?:jpe?g|png|webp|avif)$/i;
const SAFE_ASSET = /\.(?:svg|png|jpe?g|webp|avif|gif|ico|woff2?)$/i;
const PREVIEW_ONLY_ASSET_DIRECTORIES = new Set(["fam-preview-items"]);

function copyRelative(root, dest, relative, published) {
  const source = join(root, relative);
  if (!existsSync(source)) throw new Error(`Missing required FAM static file: ${relative}`);
  const target = join(dest, relative);
  mkdirSync(resolve(target, ".."), { recursive: true });
  copyFileSync(source, target);
  published.push(relative);
}

function copySafeAssetTree(root, dest, relative, published) {
  const source = join(root, relative);
  if (!existsSync(source)) throw new Error(`Missing required FAM asset directory: ${relative}`);
  for (const item of readdirSync(source, { withFileTypes: true })) {
    const child = join(relative, item.name);
    if (item.isDirectory()) {
      copySafeAssetTree(root, dest, child, published);
    } else if (item.isFile() && (SAFE_ASSET.test(item.name) ||
      (relative === join("holiday-preview", "assets", "letterpress") && ["literata.ttf", "ofl.txt"].includes(item.name.toLowerCase())))) {
      copyRelative(root, dest, child, published);
    } else {
      throw new Error(`Unsupported FAM public asset: ${child}`);
    }
  }
}

export function buildFAMPublicBundle({ root = process.cwd(), destination = join(root, "dist") } = {}) {
  const sourceRoot = resolve(root);
  const targetRoot = resolve(destination);
  if (targetRoot === sourceRoot || sourceRoot.startsWith(targetRoot + "/")) {
    throw new Error("Release directory must not contain the source tree");
  }
  if (basename(targetRoot) !== "dist") throw new Error("Release destination must be named dist");
  rmSync(targetRoot, { recursive: true, force: true });
  mkdirSync(targetRoot, { recursive: true });
  const files = [];
  for (const filename of CORE_FILES) copyRelative(sourceRoot, targetRoot, filename, files);
  for (const item of readdirSync(sourceRoot, { withFileTypes: true })) {
    if (item.isFile() && IMAGE_PATTERN.test(item.name)) {
      copyRelative(sourceRoot, targetRoot, item.name, files);
    }
  }
  for (const item of readdirSync(join(sourceRoot, "assets"), { withFileTypes: true })) {
    if (item.isDirectory() && PREVIEW_ONLY_ASSET_DIRECTORIES.has(item.name)) continue;
    if (!item.isFile() || !SAFE_ASSET.test(item.name)) {
      throw new Error(`Unsupported FAM public asset: ${item.name}`);
    }
    copyRelative(sourceRoot, targetRoot, join("assets", item.name), files);
  }
  copySafeAssetTree(sourceRoot, targetRoot, "holiday-preview/assets", files);
  copyRelative(sourceRoot, targetRoot, join(".well-known", "fam-domain-health.json"), files);
  return files.sort();
}

export function writeStaticFile(destination, name, content) {
  writeFileSync(join(resolve(destination), name), content, "utf8");
}

