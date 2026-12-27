import { RU_MIGRATION_TABLES } from './synthetic-batch-migration.mjs';
import { RU_TABLE_MIGRATION_POLICY } from './fam-table-migration-policy.mjs';
import { classifyMigrationCoverage, IMPORTER_TARGETS } from './migration-importer-inventory.mjs';

const rows=classifyMigrationCoverage(RU_MIGRATION_TABLES,RU_TABLE_MIGRATION_POLICY);
const counts=Object.fromEntries(['direct','derived','link_gated','reviewed_archive','no_writer'].map(status=>[status,rows.filter(row=>row.status===status).length]));
const pending=rows.filter(row=>row.status==='no_writer');
const actionCounts=Object.fromEntries([...new Set(pending.map(row=>row.next_action))].sort().map(action=>[
 action,pending.filter(row=>row.next_action===action).length,
]));
console.log('# FAM RU — покрытие переносом целевых таблиц');
console.log('');
console.log(`- Таблиц в миграционном каталоге: **${rows.length}**`);
console.log(`- Прямые writer-ы: **${counts.direct}** таблицы в **${Object.keys(IMPORTER_TARGETS).length}** модулях`);
console.log(`- Производные таблицы: **${counts.derived}**`);
console.log(`- Связь аккаунта только после обеих проверок личности: **${counts.link_gated}**`);
console.log(`- Отдельный архив после проверки каждой записи: **${counts.reviewed_archive}**; рабочая очередь не заполняется.`);
console.log(`- Без отдельного writer-а: **${counts.no_writer}**`);
console.log(`- Разбор этих ${counts.no_writer} таблиц: ${actionCounts.resolve_before_import??0} требуют решения до возможного импорта; ${actionCounts.create_fresh_target_state??0} создаются с нуля в RU; ${actionCounts.create_fresh_target_proof??0} требуют новой проверки личности, старые доказательства не копируются.`);
console.log('- Отдельно: производная `fam_account_suspension_audit` также требует поштучного решения и проверки администратора, хотя технический writer уже есть.');
console.log('- Это только карта кода. Она не доказывает полноту исходного экспорта, разрешение на перенос, успешную интеграцию YDB или возможность запуска.');
console.log('');
console.log('| Таблица | Код импорта | Следующее действие | Условие/сверка |');
console.log('|---|---|---|---|');
for(const row of rows){
 const writer=row.writer??'—';
 const nextAction=row.next_action??'НЕ КЛАССИФИЦИРОВАНО';
 const review=(row.required_review??'Нет описания').replaceAll('|','\\|');
 console.log(`| \`${row.table}\` | ${row.status}${writer==='—'?'':` — \`${writer}\``}${row.archive_target?` → \`${row.archive_target}\``:''} | \`${nextAction}\` | ${review} |`);
}
