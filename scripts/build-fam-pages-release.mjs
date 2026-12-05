import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildFAMPublicBundle, writeStaticFile } from "./fam-release-bundle.mjs";

export function buildFAMPagesRelease({ root = process.cwd(), destination = join(root, "dist") } = {}) {
  const targetRoot = resolve(destination);
  const files = buildFAMPublicBundle({ root: resolve(root), destination: targetRoot });
  // The artifact is deployed directly, but this also keeps it safe if it is
  // ever served from a branch-based Pages source.
  writeStaticFile(targetRoot, ".nojekyll", "");
  files.push(".nojekyll");
  return files.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = buildFAMPagesRelease();
  console.log(`Packaged ${files.length} safe public FAM files for GitHub Pages.`);
}
