# SDLC evidence observation

This is an advisory, offline tool. It does not approve, merge, deploy, enqueue, or change task state. Evidence references and identities must be obtained from trusted systems by the caller. A positive result only means the supplied fields meet the contract. It does not authenticate those fields.

`node scripts/fam-sdlc-evidence.mjs task.json` checks the task owner, risk, scope, revision, criteria, evidence for each criterion, independent review and a verified result. Critical work and releases also require a distinct owner approval. Supply `events` timestamps for requested, planned, built, tested, reviewed, approved, released and fixed. Missing or reversed times remain unknown. The output is observation only.

`node scripts/fam-sdlc-replay.mjs CHECKOUT PR_NUMBER` runs the selected historical Node test at the pinned revision in a separate checkout. It rejects a different revision. Add `--candidate` to evaluate a different checkout. Browser and PostgreSQL cases require their existing isolated environments and are reported as unavailable by this command. Run only trusted checkouts. Test output is summarized without copying logs into the report.

The historical cases link to public pull requests in `tests/fixtures/fam-sdlc-historical.json`. A passing test at a candidate revision is evidence of that test only. Compare against the base with the same test copied into a separate checkout. A missing dependency or failed setup is inconclusive. The contract tests use synthetic evidence and do not simulate independent human approval.

`node scripts/fam-sdlc-evidence.mjs --score PR_NUMBER attempt.json` scores detection, reproduction, correction and proof. The attempt includes the owner, candidate revision, finding, before and after test evidence, review and result. Finding and test evidence must name the case criterion and the corresponding revision. The baseline must fail and the candidate must pass. Proof also requires an independent review and verified result. Resolve all references against trusted sources before using the score.

Before integrating the observer into a scheduled workflow, compare its recommendations with actual reviewer decisions. Keep existing approval and release gates in force.

## GitHub-backed observation

Run `node scripts/fam-sdlc-github.mjs PR_NUMBER candidate` or use `released` to request release evidence. This command makes read-only GitHub API requests. An optional `GITHUB_TOKEN` supplies read access and is never included in output. The repository and API origin are fixed. Report URLs and identities are never accepted as evidence. Network errors, rate limits and incomplete pages fail closed.

The policy covers a narrow set of changes to the observer, the price formatter, the agent report formatter and ordinary documentation. Each has a configured CI contract. Mixed changes, renamed or removed files, security-sensitive paths, workflow changes and unregistered files require manual review. Checks must match the exact PR head and the workflow file on main. This policy does not prove every possible product requirement.

The observation workflow runs the GitHub, evidence, scope, price and report tests explicitly. It checks out a fixed trusted revision, verifies pinned tests and dependencies, and runs the trusted contracts against the selected candidate modules. A changed pinned test or dependency requires a reviewed update to the pins. The workflow is read-only and has no production credentials. The initial workflow and pin changes require manual review. Protection against a malicious change to the workflow itself requires an independently enforced required workflow or equivalent repository protection. A PR-controlled workflow alone cannot provide that guarantee.

Reviews must be submitted on the exact head. The PR author and GitHub-linked commit authors and committers cannot supply independent review. A reviewer with write, maintain or admin permission must approve. Owner authorization is a separate approval on the exact head, or an explicit `/approve SHA` issue comment by the GitHub repository owner. The owner can revoke a comment authorization with `/revoke SHA`. A comment never counts as independent review and does not satisfy GitHub branch protection. Unavailable identity or permission data leaves the result unconfirmed. GitHub user identity alone cannot establish that two accounts are controlled by different people. Review and permission administration remain necessary.

For release evidence, the PR must be merged, the merge revision must have a successful production deployment status, and a successful postrelease-verification check must originate from the unchanged, trusted postrelease workflow on a push. Missing infrastructure or inaccessible data leaves release unconfirmed. The observer never merges, deploys or changes database state.

The offline evidence command is synthetic only. Its output is not authenticated evidence and must not be used to approve work.

## Observation record, 18 December 2026

GitHub Actions runs were inspected for the recorded historical revisions of PRs [295](https://github.com/spartakdubov059/fam-website/pull/295), [303](https://github.com/spartakdubov059/fam-website/pull/303) and [305](https://github.com/spartakdubov059/fam-website/pull/305). Their recorded workflows succeeded. The GitHub review API returned no submitted reviews for these PRs. These are historical revisions, and the PRs have stacked bases. No independent review decision or release was established by this sample. The current observer policy is limited to observer changes, so these tasks are outside its supported scope.

PR [308](https://github.com/spartakdubov059/fam-website/pull/308) was also observed before this update. Its moderation check succeeded, but the observation workflow differed from main, no owner or independent approval was present, and the PR was not merged. The decision was unconfirmed.

No comparable manual duration or end-to-end completion timestamp was available. Time saved is unmeasured. No release is confirmed by this sample. No production or database changes were made.

## Проверка основной ветки и актуальности решения

Наблюдатель принимает только PR в `main`. Для объединённого PR он сверяет
коммит объединения с текущей основной веткой через GitHub Compare. Отдельно
проверяются развёртывание и проверка после публикации. Перед подтверждением
повторно читаются отзывы, команды владельца и состояние PR. Изменение снимка
снимает подтверждение. Это проверка наблюдаемого состояния, она не разрешает
автоматическое объединение или публикацию.
