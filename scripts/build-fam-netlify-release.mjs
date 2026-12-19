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

// Never write live upstream rules into an ordinary build or deploy preview.
const AUTH_UPSTREAM = "https://tfacqpljrvfpcrhdovbu.supabase.co/auth/v1";
const AUTH_PROXY_PATHS = Object.freeze(["settings", "signup", "token", "user", "logout"]);
export function buildFAMNetlifyRelease({ root = process.cwd(), destination = join(root, "dist"), authProxyProduction = false } = {}) {
  const sourceRoot = resolve(root);
  const targetRoot = resolve(destination);
  const files = buildFAMPublicBundle({ root: sourceRoot, destination: targetRoot });
  writeStaticFile(targetRoot, "_headers", NETLIFY_HEADERS);
  files.push("_headers");
  if (authProxyProduction) {
    writeStaticFile(targetRoot, "_redirects", AUTH_PROXY_PATHS.map(path =>
      `/wave-auth/${path} ${AUTH_UPSTREAM}/${path} 200!`).join("\n") + "\n");
    files.push("_redirects");
  }
  const health = JSON.parse(readFileSync(join(targetRoot, "fam-domain-health.json"), "utf8"));
  if (health.site !== "famru" || health.ok !== true) {
    throw new Error("Netlify health marker does not declare ready=true");
  }
  return files.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Explicit manual release flag is accepted only from the approved CI job.
  const authProxyProduction = process.argv.includes("--auth-proxy-production");
  if (authProxyProduction && !(process.env.GITHUB_ACTIONS === "true" &&
      process.env.GITHUB_REF === "refs/heads/main" && process.env.FAM_APPROVED_AUTH_PROXY === "true")) {
    throw new Error("Live Auth proxy requires the approved main-only manual release workflow");
  }
  const files = buildFAMNetlifyRelease({ authProxyProduction });
  console.log(`Packaged ${files.length} public FAM files for Netlify, excluding repository internals.`);
}
