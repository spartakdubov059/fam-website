# PR #233 — независимая проверка юридических миграций и отката

**Статус:** пакет для независимого review. Не является одобрением, разрешением на merge или production-внедрение.

## Точные ревизии

- Текущий кодовый head PR #233: `8645380b63b0f63b110c10c0e6a6cf5cc7645947` (включает точное сравнение column/default ACL и memberships).
- PR #233 base / head PR #231: `091c7646e895351a8bc16fac52f5bfe1b8bb78f0`
- PR #231 base / head PR #230: `9c811f3039176422643a29a90249066c80a90a23`
- Основные 8 migration sources: PR #213 candidate `e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8`
- Две дополнительные юридические миграции: PR #229 head `9d7a5a082bdbfe53f5fcce82a29a206265ba6f30`
  - `20261201050000_fam_minjust_legal_catalog_monitor.sql`: `01f111b56778dd927911cac73a9ab6fc9aba665c`
  - `20261201060000_fam_regulation_draft_observation_archive.sql`: `a19640f2bdd99fc5224a8f18a3903ce3e1fe9e74`
- Migration ledger PR #215: `c345c161b8d60252895d9bfa0a6d8c8b9189c220`

## CI и локальные результаты

- [FAM forward migration preflight — run 46680769295](https://github.com/spartakdubov059/fam-website/actions/runs/46680769295): success на текущем head; GitHub job выполнил pinned-source rehearsal, установку PGlite и полный 10-migration replay/rollback на current-schema fixture.
- [Moderation regression tests — run 46680769349](https://github.com/spartakdubov059/fam-website/actions/runs/46680769349): success на текущем head.
- Предыдущие проверки остаются историческими: [preflight run 46640912428](https://github.com/spartakdubov059/fam-website/actions/runs/46640912428) и [moderation run 46640912442](https://github.com/spartakdubov059/fam-website/actions/runs/46640912442).
- Локально на PGlite 0.6.0 / PostgreSQL 17.5: 10 миграций прошли полный цикл; четыре доступных профильных Node test-файла — 35/35 и `git diff --check` прошёл.

## Проверка reviewer

Сначала проверить последний PR head и дождаться CI на нём. Для локального replay:

1. Получить PR #233 checkout и pinned sources #213/#229.
2. Установить зависимость тестового fixture:
   `npm ci --ignore-scripts --prefix tests/fixtures/fam-current-schema-replay`
3. Убедиться, что первые восемь файлов соответствуют candidate PR #213, а два дополнительных файла совпадают с закреплёнными blob SHA выше.
4. Запустить `node scripts/fam-current-schema-replay.mjs` с `FAM_MIGRATION_REPOSITORY`, указывающим на временный candidate после exact-source overlay.
5. Проверить, что непустой каждый юридический архив отдельно блокирует rollback; пустая схема после rollback полностью совпадает с исходным снимком по объектам каталога, RLS/grants и routines; затем все 10 миграций применяются снова.
6. Запустить доступные в этом checkout тесты: `node --test tests/security/fam-forward-migration-preflight.test.mjs tests/security/fam-forward-migration-rehearsal.test.mjs tests/security/fam-governance-bridge.test.mjs tests/security/fam-agent-governance.test.mjs`.

## Текущая-schema грантовая сверка

Одноразовый fixture overlay исправляет только disposable bootstrap: удаляет вымышленные table grants для `supabase_admin`, добавляет недостающие `TRUNCATE` для `service_role`, selective column ACL, default ACL и scoped role memberships. На текущем live catalog read-only запросами подтверждены **413 table grants**, **37 column ACL**, **89 default ACL entries** и **7 scoped memberships**; replay требует точного совпадения наборов и grant options. Ролевые capability flags сверяются для шести app roles, при этом тест явно фиксирует известное отличие bootstrap `postgres` в PGlite. Overlay не является migration и не должен применяться к production.

## Вопросы проверки

- Убедитесь, что rollback удаляет все объекты #225/#229 и ничего не удаляет при наличии записей ни в одном append-only архиве.
- Проверьте права на обе таблицы/RPC и отсутствие лишнего доступа для anon/authenticated.
- Проверьте exact pinning PR #229 source и запрет перезаписи файлов при overlay.
- Проверьте, что этот новый допустимый PR base строго равен SHA #231 и не расширяет preflight на произвольные ветки.
- Отдельно укажите, какие различия PGlite 0.6.0 / PostgreSQL 17.5 не дают переносить выводы на managed Supabase.
- Проверьте, что сравнение default ACL не меняет и не удаляет grants: overlay выполняется только перед миграциями в новой disposable PGlite базе.
- Проверьте точные ожидаемые наборы column grants/default ACL и `ADMIN OPTION` для authenticator/postgres memberships в replay-коде.

## Границы вывода

Это актуальный schema-only bootstrap без строк пользователей. Он не восстанавливает подлинную историческую схему до первой миграции 8 ноября и не является полной репликой Supabase. Проверка не доказывает поведение Auth, Storage, Realtime, Vault, managed extensions или production deployment. SQL rollback предназначен только для одноразовой изолированной репетиции. PR остаётся draft; требуется отдельный независимый GitHub review и отдельное решение владельца перед любым внедрением.

## Состояние независимого review

CI и локальные проверки не являются независимым одобрением. На момент обновления PR остаётся draft без назначенного reviewer; Codex Security diff scan не смог распознать checkout как Git worktree. Human/security review ещё требуется.
