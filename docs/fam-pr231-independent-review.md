# PR #231 — пакет независимой проверки

**Статус:** пакет для независимого review; не является одобрением, разрешением на merge или подтверждением совместимости с production.

## Точные ревизии и CI

- Репозиторий: `spartakdubov059/fam-website`
- PR #231 head: `ac99cf0a304502f91e9f3ab86632e920e2118976`
- База PR #231 и head родительского PR #230: `9c811f3039176422643a29a90249066c80a90a23`
- Зафиксированный migration candidate PR #213: `e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8`
- Зафиксированная версия migration ledger PR #215: `c345c161b8d60252895d9bfa0a6d8c8b9189c220`
- [FAM forward migration preflight — run 19](https://github.com/spartakdubov059/fam-website/actions/runs/46630095124)
- [Moderation regression — run 1534](https://github.com/spartakdubov059/fam-website/actions/runs/46630095024)

Review следует выполнять именно на указанных SHA. При изменении базы, head, candidate или ledger нужно повторить проверку. Ни CI, ни авторский локальный replay не считаются независимым review.

## Файлы изменения

- `.github/workflows/fam-forward-migration-preflight.yml`
- `docs/sql/fam-current-schema-non-lifecycle-rollback.sql`
- `scripts/fam-current-schema-replay.mjs`
- `tests/fixtures/fam-current-schema-replay/current-schema-bootstrap.sql`
- `tests/fixtures/fam-current-schema-replay/manifest.json`
- `tests/fixtures/fam-forward-migration-plan-2026-12-01.json`
- `tests/security/fam-forward-migration-rehearsal.test.mjs`

## Воспроизводимые проверки

В чистом checkout PR #231 с Node.js 22:

```sh
git diff --check 9c811f3039176422643a29a90249066c80a90a23..ac99cf0a304502f91e9f3ab86632e920e2118976
node --test tests/security/fam-forward-migration-preflight.test.mjs tests/security/fam-forward-migration-rehearsal.test.mjs
npm ci --ignore-scripts --prefix tests/fixtures/fam-current-schema-replay
```

Получить точный кандидат отдельным локальным checkout и выполнить тестовый replay:

```sh
git fetch origin e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8
git worktree add --detach .review-candidate e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8
FAM_MIGRATION_REPOSITORY="$PWD/.review-candidate" node scripts/fam-current-schema-replay.mjs
```

Replay запускает PGlite 0.6.0 / PostgreSQL 17.5, не подключается к Supabase и использует только синтетические записи. SQL из `docs/sql/fam-current-schema-non-lifecycle-rollback.sql` предназначен исключительно для этой одноразовой репетиции; применять его к рабочей базе нельзя.

## Вопросы reviewer

1. Проверьте полный дифф и согласованность SHA родительской PR-базы, migration candidate, ledger и workflow.
2. Убедитесь, что rollback охватывает все объекты восьми зафиксированных миграций, восстанавливает каталог и права и не удаляет накопленные записи. Отдельно проверьте, что LEGAL archive rollback останавливается при наличии записи.
3. Проверьте точность снимка прав bootstrap и assertions RLS/RPC; отметьте поведение PostgreSQL/Supabase, которое PGlite не моделирует.
4. Проверьте изоляцию: workflow без секретов и записи в production; fixture без пользовательских строк; тестовые данные ограничены синтетическими маркерами.
5. Укажите дефекты либо подтвердите отсутствие найденных дефектов на точном head; не делайте вывод о полном Supabase replay или исторической схеме.
6. Зафиксируйте отдельный формальный GitHub review. Одобрение владельца на внедрение и независимое reviewer approval — разные решения.

## Ограничения

Fixture отражает доступную **текущую schema-only структуру**, а не историческое состояние до 8 ноября и не полный Supabase. Проверка не доказывает совместимость Auth, Storage, Realtime, Vault, managed extensions, конфигурации платформы или production-развёртывания. Исторический baseline остаётся недоступным до появления достоверного schema-only экспорта. PR остаётся draft; merge и применение миграций не разрешены этим пакетом.
