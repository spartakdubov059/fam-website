// Offline planning guard only. No SQL execution, network, or deployment.
// Inputs must be produced from a trusted schema-only export and pinned Git trees.
export function validateForwardMigrationPlan(plan, ledger, currentLedger, files) {
  function check(ok, message) { if (!ok) throw new Error(message); }
  const parse = filename => {
    const m = typeof filename === "string" && /^(\d{14})_[a-z0-9_]+\.sql$/.exec(filename);
    check(m, "Invalid migration filename");
    return m[1];
  };
  function uniqueVersions(names) {
    const versions = names.map(parse);
    check(new Set(versions).size === versions.length, "Duplicate migration version");
    return versions;
  }
  function ledgerNames(rows) {
    check(Array.isArray(rows), "Invalid migration ledger");
    return rows.map(({version,name}) => {
      check(typeof version === "string" && /^\d{14}$/.test(version) &&
        typeof name === "string" && /^[a-z0-9_]+$/.test(name), "Invalid ledger entry");
      return version + "_" + name + ".sql";
    }).sort();
  }
  check(plan?.kind === "forward-compatibility-preflight-only", "Invalid plan");
  check(/^[a-f0-9]{40}$/.test(plan.candidate_head) && /^[a-f0-9]{40}$/.test(plan.ledger_head), "Unpinned plan");
  const applied = ledgerNames(ledger.applied), live = ledgerNames(currentLedger);
  const versions = uniqueVersions(applied);
  uniqueVersions(live);
  check(applied.length === plan.applied_count && applied.length > 0 &&
    JSON.stringify(applied) === JSON.stringify(live), "Migration ledger drift");
  check(Array.isArray(ledger.source_missing) && ledger.source_missing.length === 0, "Missing applied migration source");
  check(Array.isArray(plan.excluded_historical) && Array.isArray(ledger.repository_unapplied) &&
    JSON.stringify([...plan.excluded_historical].sort()) === JSON.stringify([...ledger.repository_unapplied].sort()), "Historical exclusion drift");
  const excluded = plan.excluded_historical;
  const latest = versions.at(-1);
  check(excluded.every(name => parse(name) <= latest), "Invalid historical exclusion");
  check(Array.isArray(plan.pending) && plan.pending.length > 0, "Empty pending plan");
  const pending = plan.pending.map(x => x.filename);
  check(pending.every(name => parse(name) > latest), "Pending migration not newer than ledger");
  check(JSON.stringify([...pending].sort()) === JSON.stringify(pending), "Migration order changed");
  const expected = [...applied, ...excluded, ...pending].sort();
  uniqueVersions(expected);
  check(Array.isArray(files), "Missing combined tree");
  const actual = files.map(x => x.filename).sort();
  uniqueVersions(actual);
  check(JSON.stringify(actual) === JSON.stringify(expected), "Unexpected or missing SQL source in combined tree");
  const byName = new Map(files.map(x => [x.filename, x]));
  for (const entry of plan.pending) {
    check(typeof entry.blob_sha === "string" && /^[a-f0-9]{40}$/.test(entry.blob_sha) &&
      byName.get(entry.filename)?.blob_sha === entry.blob_sha, "Pending SQL blob mismatch");
  }
  return Object.freeze({status:"preflight_only", applied:applied.length,
    excluded:excluded.length, pending:Object.freeze([...pending]),
    historicalReplay:"not_run", forwardReplay:"not_run", releaseAuthorized:false});
}
