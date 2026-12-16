import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildFAMPublicBundle, writeStaticFile } from "./fam-release-bundle.mjs";
export { CORE_FILES } from "./fam-release-bundle.mjs";
const NETLIFY_HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY

/
  Cache-Control: no-cache, no-store, must-revalidate

/index.html
  Cache-Control: no-cache, no-store, must-revalidate

/fam-domain-health.json
  Access-Control-Allow-Origin: https://spartakdubov059.github.io
  Cache-Control: no-store
`;

export function buildFAMNetlifyRelease({ root = process.cwd(), destination = join(root, "dist") } = {}) {
  const sourceRoot = resolve(root);
  const targetRoot = resolve(destination);
  const files = buildFAMPublicBundle({ root: sourceRoot, destination: targetRoot });
  writeStaticFile(targetRoot, "_headers", NETLIFY_HEADERS);
  files.push("_headers");
  const health = JSON.parse(readFileSync(join(targetRoot, "fam-domain-health.json"), "utf8"));
  if (health.site !== "famru" || health.ok !== true) {
    throw new Error("Netlify health marker does not declare ready=true");
  }
  return files.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = buildFAMNetlifyRelease();
  console.log(`Packaged ${files.length} public FAM files for Netlify, excluding repository internals.`);
}
