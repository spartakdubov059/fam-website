import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLegacyAgentDailyReports } from './agent-daily-report-migration.mjs';
import { createAgentDailyReportYdbImporter } from './agent-daily-report-ydb-import.mjs';

const metrics=()=>({
  listings:{active:12,new_24h:2},
  safety:{unreviewed:3,high_unreviewed:1},
  account_requests:{deletion_pending:1,active_suspensions:2},
  ideas:{pending:4,approved:5,rejected:6},
  tasks:{queued:7,completed_24h:8,blocked_24h:9,failed_24h:10},
});
const row=(overrides={})=>({report_date:'2026-11-27',generated_at:'2026-11-27T15:00:00.654321+03:00',metrics:metrics(),...overrides});

test('maps aggregate fields only, rebuilds safe summary and keeps timestamp precision',()=>{
  const mapped=mapLegacyAgentDailyReports([row()]);
  assert.equal(mapped.ok,true);
  assert.deepEqual(mapped.reports,[{
    report_date:'2026-11-27',
    generated_at:'2026-11-27T12:00:00.654321Z',
    summary:'FAM — сводка за 27.11.2026: активных объявлений 12, новых за сутки 2; непроверенных сигналов безопасности 3, из них высокого уровня 1; запросов на удаление 1; идей ждут решения 4; задач в очереди 7; задач выполнено за сутки 8.',
    metrics_json:JSON.stringify(metrics()),
  }]);
  assert.equal(mapped.live_import_authorized,false);
});

test('rejects source summary, unknown metrics and invalid aggregate values',()=>{
  assert.equal(mapLegacyAgentDailyReports([{...row(),summary:'arbitrary source text'}]).code,'INVALID_AGENT_DAILY_REPORT_ROW');
  assert.equal(mapLegacyAgentDailyReports([row({metrics:{...metrics(),raw_output:'secret'}})]).code,'INVALID_AGENT_DAILY_REPORT_METRICS');
  const inconsistent=metrics();inconsistent.safety.high_unreviewed=4;
  assert.equal(mapLegacyAgentDailyReports([row({metrics:inconsistent})]).code,'INVALID_AGENT_DAILY_REPORT_METRICS');
  const oversized=metrics();oversized.tasks.failed_24h=2_147_483_648;
  assert.equal(mapLegacyAgentDailyReports([row({metrics:oversized})]).code,'INVALID_AGENT_DAILY_REPORT_METRICS');
});

test('rejects duplicate dates, invalid calendar dates, malformed timestamps and oversized batches',()=>{
  assert.equal(mapLegacyAgentDailyReports([row(),row()]).code,'DUPLICATE_AGENT_DAILY_REPORT_DATE');
  assert.equal(mapLegacyAgentDailyReports([row({report_date:'2026-02-30'})]).code,'INVALID_AGENT_DAILY_REPORT_ROW');
  assert.equal(mapLegacyAgentDailyReports([row({generated_at:'2026-11-27T12:00:00.1234567Z'})]).code,'INVALID_AGENT_DAILY_REPORT_ROW');
  assert.equal(mapLegacyAgentDailyReports(Array(10001).fill(row())).code,'INVALID_AGENT_DAILY_REPORT_ROWS');
  assert.equal(mapLegacyAgentDailyReports([]).ok,true);
});

test('importer rejects tampered summaries and incomplete or live-authorized plans before DB access',async()=>{
  let begins=0;
  const sql=()=>{throw new Error('unexpected query');};
  sql.begin=async()=>{begins++;throw new Error('unexpected transaction');};
  const importer=createAgentDailyReportYdbImporter(sql);
  const plan=mapLegacyAgentDailyReports([row()]);
  assert.equal((await importer.importBatch({...plan,reports:[]})).code,'EMPTY_AGENT_DAILY_REPORT_IMPORT');
  assert.equal((await importer.importBatch({...plan,live_import_authorized:true})).code,'INVALID_AGENT_DAILY_REPORT_IMPORT_PLAN');
  assert.equal((await importer.importBatch({...plan,reports:[{...plan.reports[0],summary:'student@example.invalid'}]})).code,'INVALID_AGENT_DAILY_REPORT_IMPORT_ROW');
  assert.equal(begins,0);
});
