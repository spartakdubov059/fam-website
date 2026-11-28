import { buildLegalConsultation } from "./fam-legal-consultation.mjs";

const REVISION = /^[0-9a-f]{40}$/i;

export function reviewPatchPaths({ scope, branch, revision, changedFiles } = {}) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0 || changedFiles.length > 200) {
    throw new Error("Patch review requires a bounded, non-empty file list.");
  }
  return buildLegalConsultation({ scope, branch, revision, changedFiles });
}

function main() {
  const [scope, branch, revision, ...changedFiles] = process.argv.slice(2);
  if (!REVISION.test(revision ?? "")) {
    throw new Error("Patch review requires an exact base revision.");
  }
  const assessment = reviewPatchPaths({ scope, branch, revision, changedFiles });
  process.stdout.write(JSON.stringify(assessment) + "\n");
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
