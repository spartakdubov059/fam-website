# PR #235 — пакет независимой проверки pgcrypto replay

**Назначение:** сократить объём независимой проверки PR #235. Этот документ не является одобрением, разрешением на merge или подтверждением совместимости с production.

## Точные изменения и CI

- PR: https://github.com/spartakdubov059/fam-website/pull/235
- Кодовый commit с исправлением allowlist и regression test: `40a534af660c974e18f7a742566ef4c402535010`.
- Базовая ревизия PR #235: `60c5c800a04dda1824f02f28ffca024f890c66e0`. Это documentation-only commit обновления review packet #233; миграционные файлы и pinned plan им не менялись.
- Первоначальный [preflight run 46703652104](https://github.com/spartakdubov059/fam-website/actions/runs/46703652104) остановился до SQL replay, потому что базовая ревизия отсутствовала в точном allowlist.
- После фикса [Offline forward-plan validation run 46704494818](https://github.com/spartakdubov059/fam-website/actions/runs/46704494818) прошёл, включая replay pending migrations и rollback assertions на disposable current-schema fixture. [Russian content safety run 46704494807](https://github.com/spartakdubov059/fam-website/actions/runs/46704494807) тоже прошёл.
- Перед review проверьте текущий head PR и последние результаты CI: документационные обновления могут менять head, но не должны менять кодовую часть.

## Воспроизводимые проверки

Из чистого checkout PR:

```sh
git diff --check <base-sha>...HEAD
node --test tests/security/fam-forward-migration-rehearsal.test.mjs tests/security/fam-forward-migration-preflight.test.mjs
```

Основная интеграционная проверка доступна в `Offline forward-plan validation` workflow PR #235. На кодовом commit `40a534a...` она проверила точное дерево источников, overlay закреплённых юридических миграций, затем применила/отменила pending migrations в одноразовой PGlite-среде. Воспроизведение не требует Supabase credentials.

## Что проверить

1. В `fam-forward-migration-plan-2026-12-01.json` разрешён только точный SHA родительской документационной ревизии `60c5...` наряду с предыдущими закреплёнными ревизиями; случайная база должна оставаться отклонённой.
2. `fam-current-schema-replay.mjs` загружает реальный bundled `pgcrypto`, удаляет только bootstrap stubs для `digest`, проверяет SHA-256 известного тестового вектора и сверяет hash синтетической записи LEGAL-архива независимым вычислением.
3. Синтетическая архивная запись очищается savepoint-ом. Проверки rollback guards должны показать отказ удаления архива, если в нём есть запись.
4. Manifest точно описывает, что является настоящим расширением, а что остаётся ограниченным stub; не допускается расширять вывод CI до производственной среды.

## Ограничения и решение

Fixture основан на доступном **текущем schema-only снимке**, а не на подлинной схеме до первой миграции 8 ноября и не на полной копии Supabase. Проверка не доказывает managed Supabase, Auth/Storage/Realtime/Vault, production-конфигурацию или исторический replay. Для закрытия Фазы 1 всё ещё нужны отдельное решение владельца о приемлемости ограниченной альтернативы историческому baseline и независимый reviewer. PR #177 не связан с этой проверкой и не должен объединяться.
