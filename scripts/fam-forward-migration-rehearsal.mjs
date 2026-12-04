import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateForwardMigrationPlan } from "./fam-forward-migration-preflight.mjs";

function check(ok, message) {
  if (!ok) throw new Error(message);
}

const parseFilename = (filename) => {
  const match = typeof filename === "string" && /^(\d{14})_[a-z0-9_]+\.sql$/.exec(filename);
  check(match, "Invalid migration filename");
  return match[1];
};

export function parseMigrationTreeEntries(output) {
  check(typeof output === "string", "Invalid git tree output");
  const rows = output.split("\0").filter(Boolean).map((row) => {
    const [metadata, repositoryPath] = row.split("\t");
    const [mode, type, blob_sha] = (metadata || "").split(" ");
    const prefix = "supabase/migrations/";
    check(mode === "100644" && type === "blob" && /^[a-f0-9]{40}$/.test(blob_sha), "Non-regular migration source");
    check(repositoryPath?.startsWith(prefix), "Unexpected migration path");
    const filename = repositoryPath.slice(prefix.length);
    check(!filename.includes("/") && filename.endsWith(".sql"), "Unexpected nested migration path");
    parseFilename(filename);
    return { filename, blob_sha };
  });
  const names = rows.map((row) => row.filename);
  check(new Set(names).size === names.length, "Duplicate migration filename");
  return rows.sort((a, b) => a.filename.localeCompare(b.filename));
}

export function validatePinnedLedgerHead(plan, expectedLedgerHead) {
  check(expectedLedgerHead === plan?.ledger_head, "PR base revision differs from pinned ledger revision");
  return expectedLedgerHead;
}

export function validatePinnedPullRequestBase(plan, observedPullRequestBase, isDescendantOfPinnedParent = false) {
  const allowedBases = new Set([plan?.ledger_head]);
  if (plan?.stacked_pr_parent_head !== undefined) {
    check(/^[a-f0-9]{40}$/.test(plan.stacked_pr_parent_head), "Invalid pinned parent revision");
    allowedBases.add(plan.stacked_pr_parent_head);
  }
  if (plan?.stacked_pr_parent_heads !== undefined) {
    check(Array.isArray(plan.stacked_pr_parent_heads), "Invalid pinned parent revisions");
    for (const parentHead of plan.stacked_pr_parent_heads) {
      check(/^[a-f0-9]{40}$/.test(parentHead), "Invalid pinned parent revision");
      allowedBases.add(parentHead);
    }
  }
  check(allowedBases.has(observedPullRequestBase) || isDescendantOfPinnedParent,
    "PR base revision is outside the pinned migration chain");
  return observedPullRequestBase;
}

export function validateForwardMigrationSources({
  plan,
  ledger,
  currentLedger,
  observedCandidateHead,
  observedLedgerHead,
  baselineFiles,
  candidateFiles,
  integratedFiles,
}) {
  check(observedCandidateHead === plan?.candidate_head, "Candidate HEAD mismatch");
  check(observedLedgerHead === plan?.ledger_head, "Ledger HEAD mismatch");

  const validFiles = (files) => {
    check(Array.isArray(files), "Missing migration source files");
    const byName = new Map();
    for (const file of files) {
      const version = parseFilename(file?.filename);
      check(/^[a-f0-9]{40}$/.test(file?.blob_sha || ""), "Invalid migration source blob");
      check(!byName.has(file.filename), "Duplicate migration filename");
      byName.set(file.filename, { ...file, version });
    }
    return byName;
  };

  const baseline = validFiles(baselineFiles);
  const candidate = validFiles(candidateFiles);
  const integrated = validFiles(integratedFiles);
  const expectedBaseline = [
    ...ledger.applied.map(({ version, name }) => `${version}_${name}.sql`),
    ...plan.excluded_historical,
  ].sort();
  check(JSON.stringify([...baseline.keys()].sort()) === JSON.stringify(expectedBaseline), "Baseline migration inventory mismatch");

  for (const [filename, source] of baseline) {
    check(integrated.get(filename)?.blob_sha === source.blob_sha, "Applied migration source changed during integration");
  }
  for (const pending of plan.pending) {
    check(candidate.get(pending.filename)?.blob_sha === pending.blob_sha, "Pending candidate source mismatch");
  }

  return validateForwardMigrationPlan(
    plan,
    ledger,
    currentLedger,
    [...integrated.values()].map(({ filename, blob_sha }) => ({ filename, blob_sha })),
  );
}

function git(repo, ...args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function readTree(repo, ref) {
  return parseMigrationTreeEntries(git(repo, "ls-tree", "-r", "-z", ref, "--", "supabase/migrations"));
}

export function runForwardMigrationRehearsal({
  preflightRoot = process.cwd(),
  candidateRoot = process.env.FAM_CANDIDATE_REPOSITORY,
  ledgerRoot = process.env.FAM_LEDGER_REPOSITORY,
  pullRequestBaseRoot = process.env.FAM_PULL_REQUEST_BASE_REPOSITORY,
} = {}) {
  check(path.isAbsolute(candidateRoot || "") && path.isAbsolute(ledgerRoot || ""), "Migration source checkout paths must be absolute");
  const fixtureRoot = path.join(preflightRoot, "tests", "fixtures");
  const plan = JSON.parse(readFileSync(path.join(fixtureRoot, "fam-forward-migration-plan-2026-12-01.json"), "utf8"));
  const ledger = JSON.parse(readFileSync(path.join(fixtureRoot, "supabase-migration-ledger-2026-11-30.json"), "utf8"));
  const observedCandidateHead = git(candidateRoot, "rev-parse", "HEAD");
  const observedLedgerHead = git(ledgerRoot, "rev-parse", "HEAD");
  const expectedLedgerHead = process.env.FAM_EXPECTED_LEDGER_HEAD || plan.ledger_head;
  validatePinnedLedgerHead(plan, expectedLedgerHead);
  if (process.env.FAM_OBSERVED_PR_BASE_HEAD) {
    const observedPullRequestBase = process.env.FAM_OBSERVED_PR_BASE_HEAD;
    const exactPinnedBase = observedPullRequestBase === plan.ledger_head ||
      observedPullRequestBase === plan.stacked_pr_parent_head ||
      plan.stacked_pr_parent_heads?.includes(observedPullRequestBase);
    let isDescendantOfPinnedParent = false;
    if (!exactPinnedBase) {
      check(path.isAbsolute(pullRequestBaseRoot || ""), "Missing pinned-chain PR base checkout");
      const checkedOutBase = git(pullRequestBaseRoot, "rev-parse", "HEAD");
      check(checkedOutBase === observedPullRequestBase, "Checked-out PR base differs from event revision");
      try {
        git(pullRequestBaseRoot, "merge-base", "--is-ancestor", plan.stacked_pr_parent_head, checkedOutBase);
        isDescendantOfPinnedParent = true;
      } catch {
        isDescendantOfPinnedParent = false;
      }
    }
    validatePinnedPullRequestBase(plan, observedPullRequestBase, isDescendantOfPinnedParent);
  }
  check(observedCandidateHead === plan.candidate_head, "Checked-out candidate does not match pinned plan");
  check(observedLedgerHead === plan.ledger_head, "Checked-out ledger base does not match pinned plan");

  // Fetch only the exact base commit from the local read-only checkout. No network credentials or refs are used.
  git(candidateRoot, "fetch", "--no-tags", "--no-recurse-submodules", ledgerRoot, observedLedgerHead);
  const integratedTree = git(candidateRoot, "merge-tree", "--write-tree", observedLedgerHead, observedCandidateHead);
  check(/^[a-f0-9]{40}$/.test(integratedTree), "Integration produced conflicts or an invalid tree");

  const result = validateForwardMigrationSources({
    plan,
    ledger,
    currentLedger: ledger.applied,
    observedCandidateHead,
    observedLedgerHead,
    baselineFiles: readTree(ledgerRoot, observedLedgerHead),
    candidateFiles: readTree(candidateRoot, observedCandidateHead),
    integratedFiles: parseMigrationTreeEntries(git(candidateRoot, "ls-tree", "-r", "-z", integratedTree, "--", "supabase/migrations")),
  });
  return Object.freeze({ ...result, integratedTree });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runForwardMigrationRehearsal();
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(JSON.stringify({ status: "preflight_failed", reason: /^[A-Za-z0-9 _-]{1,120}$/.test(error?.message || "") ? error.message : "unexpected_error" }));
    process.exitCode = 1;
  }
}
