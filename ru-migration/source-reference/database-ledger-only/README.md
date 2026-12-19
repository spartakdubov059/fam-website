# Миграции, найденные только в журнале базы

Эти три SQL-файла — точные read-only копии из ветки `codex/fam-migration-ledger-reconcile-20261130` (`9f333573d2ea15ba80f653c2e169abc46526f59c`) репозитория `spartakdubov059/fam-website`. Они отсутствуют в snapshot `main` `3f2f00f9a26be8254b1a2508eb569783461b1c3a` и не входят в его 90-файловый инвентарь. Каталог `compat/verify-source-inventory.mjs` намеренно не считает эти дополнительные материалы файлами `main`.

Проверка 4 декабря 2026 сопоставила имена/версии read-only журнала базы с файлами `main`. Нормализованные тела функций совпали с активным каталогом PostgreSQL для `enqueue_idea_image_moderation_task` и `claim_idea_image_moderation_tasks` из миграции 2, а также для `finish_idea_image_moderation_task` из миграции 3. Синтетическая проверка исходного regex подтвердила обычные пути JPG, PNG и WebP. Подробности и границы проверки: [`VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md`](../../VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md).

Git blob SHA-1 сверены с GitHub:

| Файл | Git blob SHA-1 |
|---|---|
| `20261115192429_add_private_idea_photo_moderation_queue.sql` | `aa1ae854423f1184ca3dd1b573660a0ceda6b309` |
| `20261115193221_support_multiple_private_idea_photo_review_jobs.sql` | `90c326cd45de8f6ce18a8ebc611de5d702345ff0` |
| `20261115193309_preserve_pending_until_all_idea_photos_reviewed.sql` | `096254f2739f9da4e4c3e468de8b477363c9d6c4` |

Копии предназначены только для аудита. Они не запускались и не применялись; SQL Supabase не является схемой YDB.
