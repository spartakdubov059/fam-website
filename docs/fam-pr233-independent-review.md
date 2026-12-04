# PR #233 — независимая проверка юридических миграций и отката

**Статус:** пакет для независимого review. Не является одобрением, разрешением на merge или production-внедрение.

## Точные ревизии

- Кодовый кандидат replay: `94ce40d4875ea00307c52ee3eb7d8c81bb708ac2`. Последующие commits этой PR изменяют только review-пакет и условие запуска workflow; replay-код и SQL-кандидат не менялись. Перед review получать текущий HEAD и проверки из [GitHub PR #233](https://github.com/spartakdubov059/fam-website/pull/233) — SHA в этом документе не является указанием текущего HEAD.
- PR #233 base = точный текущий head PR #231: `13d7aa93e13fdccfbe543a10232c67bb04ba319a`.
- PR #231 основан на PR #223 head `753dc9ce5caf7d70110738db617fdef1e37192cb`; head PR #230 `f3e842f1a0aafbbc41510754e38771a594afb319` является предком head PR #231 (проверено сравнением commit ancestry).
- Основной pinned migration candidate: PR #213 `21682b4552877a66c7edf931550c91b493770783`, включая девять миграций. Текущая голова PR #213 — `0480500f881e8f24b056b8974f0b80b4b8d290d2`; сравнение показывает один последующий commit только в `scripts/fam-agent-governance.mjs` и его тесте, без изменения SQL-миграций.
- Две юридические миграции закреплены по blob SHA из source commit `9d7a5a082bdbfe53f5fcce82a29a206265ba6f30`. Эти же два файла на текущем PR #229 head `c0c32529b64922142d7b3a498c47670d487f3f02` имеют идентичные blob SHA; другие изменения PR #229 в этом replay не входят.
  - `20261201050000_fam_minjust_legal_catalog_monitor.sql`: `01f111b56778dd927911cac73a9ab6fc9aba665c`
  - `20261201060000_fam_regulation_draft_observation_archive.sql`: `a19640f2bdd99fc5224a8f18a3903ce3e1fe9e74`
- Migration ledger PR #215: `c345c161b8d60252895d9bfa0a6d8c8b9189c220`

## CI и локальные результаты

На исходном кодовом дереве `94ce40d4875ea00307c52ee3eb7d8c81bb708ac2` локально на PGlite 0.6.0 / PostgreSQL 17.5 11 миграций прошли forward, rollback с точным сравнением каталога и повторное применение; 14/14 профильных тестов и `git diff --check` прошли.

На review-only голове `45cf392d613c985cf57ddfe662bf4bff86250852` прошли [FAM forward migration preflight — run 49](https://github.com/spartakdubov059/fam-website/actions/runs/47358188973) и [Moderation regression — run 1893](https://github.com/spartakdubov059/fam-website/actions/runs/47358189086). На следующей review-only голове `c9b6bc78a43b22988f7e234430ff257c60e05e6b` повторно прошли [forward preflight](https://github.com/spartakdubov059/fam-website/actions/runs/47419484038) и [moderation](https://github.com/spartakdubov059/fam-website/actions/runs/47419484097). Сверяйте актуальный статус через [страницу проверок PR #233](https://github.com/spartakdubov059/fam-website/pull/233/checks).

## Проверка reviewer

Сначала проверить последний PR head и дождаться CI на нём. Для локального replay на текущем PR head:

1. Получить PR #233 checkout и pinned sources #213/#229.
2. Установить зависимость тестового fixture:
   `npm ci --ignore-scripts --prefix tests/fixtures/fam-current-schema-replay`
3. Убедиться, что девять migration-файлов соответствуют закреплённому candidate PR #213, а два дополнительных файла совпадают с закреплёнными blob SHA выше.
4. Запустить `node scripts/fam-current-schema-replay.mjs` с `FAM_MIGRATION_REPOSITORY`, указывающим на временный candidate после exact-source overlay.
5. Проверить, что непустой каждый юридический архив отдельно блокирует rollback; пустая схема после rollback полностью совпадает с исходным снимком по объектам каталога, RLS/grants и routines; затем все 11 миграций применяются снова.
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
