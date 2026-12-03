# Пакет независимой проверки: каталог проектов нормативных актов

## Проверяемая ревизия

- PR: [#229](https://github.com/spartakdubov059/fam-website/pull/229), draft, stacked on #225.
- Target branch: `codex/fam-legal-minjust-monitor-20261201` at current #225 head `cf8757e46a48ef5024bdebdebdddfbb06e88e9cb`.
- Candidate head is the current head of PR #229. Reviewers should use the exact SHA shown by GitHub at review time.
- No production database, main, user data, or Auth configuration is touched by this PR.

## Reproducible checks

From the repository root:

```sh
node --test tests/security/fam-regulation-draft-monitor.test.mjs tests/security/fam-governance-bridge.test.mjs tests/security/fam-agent-governance.test.mjs
git diff --check
```

The SQL workflow starts a disposable PostgreSQL service, applies the archive baseline, MinJust extension, and `20261201060000_fam_regulation_draft_observation_archive.sql`, then executes `tests/fixtures/fam-legal-evidence-archive/assertions.sql`. It checks RLS, direct-write restrictions, service-role RPC authorization, source/scope validation, append-only behavior, distinct FAM scopes, hash baseline, duplicate suppression, and unresolved human review.

## Security review checklist

1. Verify the XML parser rejects DTD/entities and unexpected text fields, enforces byte/item limits, and hashes only the intended fixed metadata.
2. Verify requests use the single fixed HTTPS endpoint, reject redirects, time out, and never print response bodies.
3. Verify the Edge Function accepts only the three `legal_draft_*` fixed actions, requires the Integrator secret, validates exact input and output shapes, and returns no row text.
4. Verify the private archive has forced RLS, no client grants, no direct service-role writes, fixed source identifiers/URL, append-only triggers, and idempotent hash chaining.
5. Verify the Boss report marks all changes as pending human review; no legal applicability, enacted-law status, Qwen task, release approval, or merge is inferred.
6. Verify FAM_CURRENT and FAM_RU baselines remain separate.

## Known gaps and residual risk

- The source window contains at most the newest 100 draft projects. It can miss relevant older or rapidly displaced entries.
- The catalog is for draft rulemaking, not an authoritative feed of enacted law or effective dates.
- The system detects technical snapshot changes only. It does not determine legal relevance to FAM/FAM RU; a qualified human must review candidates.
- The change remains a draft until independent review and required CI are complete. No reviewer approval is claimed in this packet.
- Migration application to the working Supabase project requires separate owner approval.
