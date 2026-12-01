# PR #233 — независимая проверка юридических миграций и отката

**Статус:** пакет проверки на конкретном коде. Не является одобрением, разрешением на merge или production-внедрение.

## Точные ревизии

- Проверенный кодовый head PR #233: `c82f48fb08c1899564803873b04c9b57fe1c2a47`
- Пакет независимой проверки добавлен отдельным документационным commit после этого head. Перед review убедитесь, что все изменения после указанного SHA — только этот файл.
- PR #233 base / head PR #231: `091c7646e895351a8bc16fac52f5bfe1b8bb78f0`
- PR #231 base / head PR #230: `9c811f3039176422643a29a90249066c80a90a23`
- Основные 8 migration sources: PR #213 candidate `e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8`
- Две дополнительные юридические миграции: PR #229 head `9d7a5a082bdbfe53f5fcce82a29a206265ba6f30`
  - `20261201050000_fam_minjust_legal_catalog_monitor.sql`: `01f111b56778dd927911cac73a9ab6fc9aba665c`
  - `20261201060000_fam_regulation_draft_observation_archive.sql`: `a19640f2bdd99fc5224a8f18a3903ce3e1fe9e74`
- Migration ledger PR #215: `c345c161b8d60252895d9bfa0a6d8c8b9189c220`

## CI и локальные результаты

- [FAM forward migration preflight — run 22](https://github.com/spartakdubov059/fam-website/actions/runs/46640912428): success на кодовом head выше. Проверены SHA источника/файлов, forward replay, обе защиты архива, rollback, точное сравнение схемы/grants, повторное применение.
- [Moderation regression — run 1537](https://github.com/spartakdubov059/fam-website/actions/runs/46640912442): success на том же кодовом head.
- Локально на PGlite 0.6.0 / PostgreSQL 17.5: 10 migration sources прошли полный цикл; профильные тесты 35/35, LEGAL/governance тесты 63/63.

## Проверка reviewer

Воспроизвести результат на неизменных SHA в чистой рабочей копии. Самый точный путь — проверить diff после кодового head, затем повторно запустить workflow PR #233. Для ручного replay:

1. Получить PR #233 checkout и pinned sources #213/#229.
2. Установить зависимость тестового fixture:
   `npm ci --ignore-scripts --prefix tests/fixtures/fam-current-schema-replay`
3. Убедиться, что первые восемь файлов соответствуют candidate PR #213, а два дополнительных файла совпадают с закреплёнными blob SHA выше.
4. Запустить `node scripts/fam-current-schema-replay.mjs` с `FAM_MIGRATION_REPOSITORY`, указывающим на временный candidate после exact-source overlay.
5. Проверить, что непустой каждый юридический архив отдельно блокирует rollback; пустая схема после rollback полностью совпадает с исходным снимком по объектам каталога, RLS/grants и routines; затем все 10 миграций применяются снова.
6. Запустить `node --test tests/security/fam-forward-migration-preflight.test.mjs tests/security/fam-forward-migration-rehearsal.test.mjs tests/security/fam-regulation-draft-monitor.test.mjs tests/security/fam-governance-bridge.test.mjs tests/security/fam-agent-governance.test.mjs`.

## Вопросы проверки

- Убедитесь, что rollback удаляет все объекты #225/#229 и ничего не удаляет при наличии записей ни в одном append-only архиве.
- Проверьте права на обе таблицы/RPC и отсутствие лишнего доступа для anon/authenticated.
- Проверьте exact pinning PR #229 source и запрет перезаписи файлов при overlay.
- Проверьте, что этот новый допустимый PR base строго равен SHA #231 и не расширяет preflight на произвольные ветки.
- Отдельно укажите, какие различия PGlite 0.6.0 / PostgreSQL 17.5 не дают переносить выводы на managed Supabase.

## Границы вывода

Это актуальный schema-only bootstrap без строк пользователей. Он не восстанавливает подлинную историческую схему до первой миграции 8 ноября и не является полной репликой Supabase. Проверка не доказывает поведение Auth, Storage, Realtime, Vault, managed extensions или production deployment. SQL rollback предназначен только для одноразовой изолированной репетиции. PR остаётся draft; требуется отдельный независимый GitHub review и отдельное решение владельца перед любым внедрением.