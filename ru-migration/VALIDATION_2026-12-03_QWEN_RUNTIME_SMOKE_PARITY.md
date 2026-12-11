# Проверка source → RU: cooldown Qwen runtime smoke — 3 декабря 2026

## Что проверено

- Сверен актуальный Git ref `origin/main`: `3f2f00f9a26be8254b1a058c101942dee2bf88791`.
- `node ru-migration/compat/verify-source-inventory.mjs origin/main` подтвердил 90 SQL-файлов upstream, 90 локальных копий (80 в основном checkout и 10 в `source-reference`), 90 имён в inventory и 0 несовпадений Git blob SHA. Скрипт только читает и хеширует SQL; он не запускает его.
- В source-файле `20261123220000_fam_qwen_runtime_smoke_dedupe.sql` для `synthetic_ci_workflow_failure` используется отдельный cooldown ключ, если `event_id` начинается с `runtime_smoke:`.
- В FAM RU `enqueueInspectorSignal` теперь строит тот же отдельный ключ и ищет недельный cooldown по `signature`. Обычный CI сигнал и ручной smoke сигнал больше не подавляют друг друга; повторный smoke по-прежнему дедуплицируется.

## Проверки кода

Команды на коммите `750825018942c9987efabf799412bbb956f67570`:

```text
node --test ru-migration/app/backend/test/ydb-agent-task-queue.test.mjs ru-migration/compat/fam-legal-agent-preflight.test.mjs
24/24 passed
git diff --check
passed
```

Тест проверяет обычный CI сигнал, отдельный первый runtime-smoke сигнал и дедупликацию повторного smoke. Свежего GitHub Actions запуска на этой ревизии нет. Disposable YDB, реальный Qwen runtime и российская облачная среда в этом прогоне не использовались.

## Границы

Перенесено только правило cooldown-подписи. Оно не включает модель, не создаёт облачные ресурсы и не подтверждает полную эквивалентность семи соседним миграциям Qwen/INSPECTOR. Эти миграции сохранены как архивные SQL-снимки и требуют отдельного semantic review. Старые утверждения о текущих `87` миграциях в этом historical inventory относятся к прежнему срезу; свежая проверка подтверждает 90 файлов на указанном ref.
