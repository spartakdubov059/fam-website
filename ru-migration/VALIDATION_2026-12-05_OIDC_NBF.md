# FAM RU — OIDC `nbf` validation

Date: 5 December 2026
Branch: `codex/fam-ru-legal-preflight-20261203`
Scope: OIDC bearer claim validation; synthetic tokens only.

## Change

The bearer authenticator previously ignored a present `nbf` claim when it was not a finite number. It now rejects a present malformed `nbf` and any `nbf` more than five seconds in the future. Valid numeric `nbf` values remain accepted.

## Verification

- `node --test ru-migration/app/backend/test/oidc-bearer.test.mjs`: 6/6 passed, including malformed, future and valid `nbf` cases.
- `node --test ru-migration/compat/synthetic-profile-stage.test.mjs`: 3/3 passed; non-empty legacy avatar URLs remain blocked until reconciliation.
- Full backend unit suite, `node --test test/*.test.mjs`: 845/845 passed.
- Full compat unit suite, `node --test *.test.mjs`: 484/484 passed.
- `git diff --check`: passed.

The full suites ran on local Node `v24.22.3`; the package declares Node `>=22.15.0 <23`, so this does not verify the supported runtime. `npm` was unavailable. The focused targeted checks and both test suites passed, but live Yandex ID/OIDC configuration and a cloud deployment remain unverified. No real identities, cloud resources, or production systems were used.
