# SDLC evidence observation

This is an advisory, offline tool. It does not approve, merge, deploy, enqueue, or change task state. Evidence references and identities must be obtained from trusted systems by the caller. A positive result only means the supplied fields meet the contract. It does not authenticate those fields.

`node scripts/fam-sdlc-evidence.mjs task.json` checks the task owner, risk, scope, revision, criteria, evidence for each criterion, independent review and a verified result. Critical work and releases also require a distinct owner approval. Supply `events` timestamps for requested, planned, built, tested, reviewed, approved, released and fixed. Missing or reversed times remain unknown. The output is observation only.

`node scripts/fam-sdlc-replay.mjs CHECKOUT PR_NUMBER` runs the selected historical Node test at the pinned revision in a separate checkout. It rejects a different revision. Add `--candidate` to evaluate a different checkout. Browser and PostgreSQL cases require their existing isolated environments and are reported as unavailable by this command. Run only trusted checkouts. Test output is summarized without copying logs into the report.

The historical cases link to public pull requests in `tests/fixtures/fam-sdlc-historical.json`. A passing test at a candidate revision is evidence of that test only. Compare against the base with the same test copied into a separate checkout. A missing dependency or failed setup is inconclusive. The contract tests use synthetic evidence and do not simulate independent human approval.

`node scripts/fam-sdlc-evidence.mjs --score PR_NUMBER attempt.json` scores detection, reproduction, correction and proof. The attempt includes the owner, candidate revision, finding, before and after test evidence, review and result. Finding and test evidence must name the case criterion and the corresponding revision. The baseline must fail and the candidate must pass. Proof also requires an independent review and verified result. Resolve all references against trusted sources before using the score.

Before integrating the observer into a scheduled workflow, compare its recommendations with actual reviewer decisions. Keep existing approval and release gates in force.
