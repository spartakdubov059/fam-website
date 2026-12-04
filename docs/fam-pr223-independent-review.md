# PR #223 — пакет независимой проверки

**Статус:** материал для review; не является одобрением, разрешением на merge или подтверждением production-совместимости.

## Как зафиксировать проверяемые ревизии

- Репозиторий: `spartakdubov059/fam-website`
- Перед review получите текущую голову PR #223 и её проверки непосредственно из GitHub. Не используйте SHA из старого отчёта или локальной ветки:

  ```sh
  gh pr view 223 --repo spartakdubov059/fam-website --json headRefOid,baseRefOid,url
  gh pr checks 223 --repo spartakdubov059/fam-website
  ```

- Закреплённая база PR / версия журнала: `c345c161b8d60252895d9bfa0a6d8c8b9189c220`
- Закреплённый кандидат миграций: `e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8`
- Результаты CI: проверки текущей головы PR #223 в GitHub; завершившийся запуск не подтверждает более новый SHA.

## Что проверяет изменение

1. Offline preflight сопоставляет точный журнал, набор migration-файлов, порядок версий и Git blob SHA. Его результат — только `preflight_only`; SQL не исполняется и разрешение на выпуск не выдаётся.
2. Отдельная репетиция применяет восемь зафиксированных pending миграций к локальному schema-only bootstrap, полученному из текущего Supabase catalog. Выборки строк Supabase не выполнялись.
3. В PGlite проверяются разрешённые lifecycle-переходы, отказ QA, сбой CI, идемпотентность, агрегаты на синтетических значениях, ограничения grants и обратный откат с проверкой сохранения синтетических task/event записей.

## Повторная проверка

В чистом checkout:

```sh
git fetch origin codex/fam-forward-migration-preflight-20261201
git fetch origin refs/pull/223/head
git checkout --detach FETCH_HEAD
git rev-parse HEAD
git diff --check c345c161b8d60252895d9bfa0a6d8c8b9189c220..HEAD
node --test tests/security/fam-forward-migration-preflight.test.mjs tests/security/fam-forward-migration-rehearsal.test.mjs

mkdir -p .review-ledger .review-candidate
git -C .review-ledger init
git -C .review-ledger remote add origin https://github.com/spartakdubov059/fam-website.git
git -C .review-ledger fetch --depth=1 origin refs/pull/215/head
git -C .review-ledger checkout --detach c345c161b8d60252895d9bfa0a6d8c8b9189c220
git -C .review-candidate init
git -C .review-candidate remote add origin https://github.com/spartakdubov059/fam-website.git
git -C .review-candidate fetch --depth=1 origin refs/pull/213/head
git -C .review-candidate checkout --detach e45bd73582214e2e6eb4a6a8b5abe9c4a3481fb8
npm ci --ignore-scripts --prefix tests/fixtures/fam-current-schema-replay
FAM_MIGRATION_REPOSITORY="$PWD/.review-candidate" node scripts/fam-current-schema-replay.mjs
```

The hosted workflow is the authoritative green CI result and also verifies the pinned ledger/candidate relation and merge-tree inventory. The SQL rehearsal may also be run locally with Node.js 22 and network access to the public npm registry; it does not need secrets.

For an additional free secret scan (tested with `detect-secrets` 1.5.0):

```sh
python3 -m pip install detect-secrets==1.5.0
changed=$(git diff --name-only c345c161b8d60252895d9bfa0a6d8c8b9189c220..HEAD)
detect-secrets scan --no-verify $changed
```

On the reviewed change set the scanner reported high-entropy hex strings that correspond to Git revision/blob identifiers and schema fixture checksums. Review any new hit; do not blanket-allow it without checking its source.

## Обязательные вопросы review

- Убедиться, что workflow остаётся read-only (`contents: read`), checkout не сохраняет credentials, секреты не передаются, а candidate/ledger refs и base SHA зафиксированы.
- Проверить fail-closed поведение offline preflight и убедиться, что оно не запускает SQL и не может авторизовать релиз.
- Проверить, что bootstrap и SQL body не содержат секретов, строк пользовательских данных или неверно заявленной исторической схемы.
- Оценить SQL splitting/replay и rollback assertions на предмет пропущенных конструкций, скрытых зависимостей расширений и несоответствий PostgreSQL/Supabase.
- Проверить, что synthetic grants/assertions действительно отражают intended boundary, и указать, какие платформенные свойства этим тестом не покрываются.

## Выводы, ограничения и остаточные риски

- Текущий bootstrap **не является** исторической схемой до 8 ноября и **не является** полноценным Supabase dump. Первые миграции Git истории датированы 8 ноября; в снимке Git до них каталог `supabase` отсутствовал.
- В изолированной среде используются ограниченные Supabase dependency stubs; не подтверждены реальные Auth/Storage/Realtime, extension behavior, platform settings, ownership/default privileges и фактический production deployment.
- PGlite PostgreSQL WASM rehearsal подтверждает полезную часть forward/rollback совместимости, но не полный replay и не production readiness.
- Полный исторический replay допустимо считать недоступным при отсутствии достоверного исходного снимка. Для проверки именно этих новых forward migrations историческая схема не требуется: текущая схема-проверка является альтернативной preflight-стратегией, проверяющей их на актуальной структуре. Она не доказывает историческую эволюцию базы и не заменяет тест на полном Supabase; достаточность для конкретного выпуска требует независимого review и отдельного решения владельца.
- Ни этот документ, ни CI, ни локальные проверки не заменяют независимого reviewer approval.
