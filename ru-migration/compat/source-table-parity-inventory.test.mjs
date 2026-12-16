import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = readFileSync(new URL('../VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md', import.meta.url), 'utf8');
const liveMetadata = readFileSync(new URL('../LIVE_SOURCE_METADATA_2026-12-05.md', import.meta.url), 'utf8');
const cronCoverage = readFileSync(new URL('../CRON_PORTING.md', import.meta.url), 'utf8');
const parity = readFileSync(new URL('../PARITY_AND_MAPPING_SNAPSHOT_2026-12-03.md', import.meta.url), 'utf8');
const sourceDecisions = readFileSync(new URL('../SOURCE_TABLE_MIGRATION_DECISIONS_2026-12-04.md', import.meta.url), 'utf8');

function rows(source, pattern) {
  return source.split(/\r?\n/).flatMap(line => {
    const match = line.match(pattern);
    return match ? [{ name: match[1], line }] : [];
  });
}

test('every catalogued Supabase table has exactly one source-to-RU parity entry', () => {
  const sourceTables = rows(catalog, /^\|\s*((?:public|private)\.[a-z0-9_]+)\s*\|/);
  const parityEntries = rows(parity, /^\|\s*`((?:public|private)\.[a-z0-9_]+)`\s*\|/);
  const sourceNames = sourceTables.map(row => row.name);
  const parityNames = parityEntries.map(row => row.name);

  assert.equal(sourceNames.length, 32, 'the reviewed source catalog must be updated explicitly when its inventory changes');
  assert.deepEqual(sourceNames.filter((name, index) => sourceNames.indexOf(name) !== index), [], 'source catalog has duplicate table rows');
  assert.deepEqual(parityNames.filter((name, index) => parityNames.indexOf(name) !== index), [], 'parity map has duplicate source rows');
  assert.deepEqual([...parityNames].sort(), [...sourceNames].sort(), 'new, missing, or invented source table needs an explicit parity decision');

  for (const { name, line } of parityEntries) {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    assert.equal(cells.length, 4, `${name} parity entry must retain mapping, implementation state, and an explicit evidence gap`);
    assert.ok(cells.every(Boolean), `${name} parity entry contains an empty disposition cell`);
  }
});

test('every source table has one explicit disposition and unresolved mappings remain blocked', () => {
  const sourceTables = rows(catalog, /^\|\s*((?:public|private)\.[a-z0-9_]+)\s*\|/).map(row => row.name);
  const decisionEntries = rows(sourceDecisions, /^\|\s*`((?:public|private)\.[a-z0-9_]+)`\s*\|/);
  const decisionNames = decisionEntries.map(row => row.name);

  assert.equal(decisionNames.length, 32, 'source decision register must track the reviewed source catalog');
  assert.deepEqual(decisionNames.filter((name, index) => decisionNames.indexOf(name) !== index), [], 'source decision register has duplicate rows');
  assert.deepEqual([...decisionNames].sort(), [...sourceTables].sort(), 'new, missing, or invented source table needs an explicit disposition');

  for (const { name, line } of decisionEntries) {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    assert.equal(cells.length, 4, `${name} decision must include disposition, target, and next gate`);
    assert.ok(cells.every(Boolean), `${name} decision contains an empty cell`);
    assert.ok(['candidate', 'blocked', 'derived', 'replace_fresh'].includes(cells[1]),
      `${name} has an unknown migration decision`);
    if (cells[1] === 'blocked') assert.match(cells[3], /owner|authority|legal|source|review|verify|decision|владельц|полномоч|юрид|источник|провер|решен|соглас|утверд|определ|подтверд/i,
      `${name} blocked decision must name the missing evidence or decision`);
  }
});

test('source scope distinguishes application tables, edge functions, auth, and storage', () => {
  const edgeSection = catalog.split('## Edge Functions')[1]?.split('\n## ')[0] ?? '';
  const edgeFunctions = rows(edgeSection, /^\|\s*([a-z0-9-]+)\s*\|\s*ACTIVE\s*\|/).map(row => row.name);
  assert.deepEqual(edgeFunctions.sort(), [
    'council-management',
    'fam-agent-coder-bridge',
    'fam-agent-worker',
    'fam-listing-image-worker',
    'moderate',
    'school-admin-access',
    'submit-content',
  ].sort(), 'the reviewed source scope must explicitly track all seven listed Edge Functions');

  const scope = catalog.split('## Границы инвентаризации источников')[1]?.split('\n## ')[0] ?? '';
  assert.match(scope, /\|\s*Схема\s+`auth`\s*\|[^\n]*\|\s*Нет\s*\|/i, 'auth must remain separate from application-table parity');
  assert.match(scope, /\|\s*Supabase Storage\s*\|[^\n]*\|\s*Нет\s*\|/i, 'Storage must be explicitly outside the 32-table count');
  assert.match(scope, /Storage objects, ключи и байты не читались/i, 'bucket metadata must not be presented as a file inventory');
  assert.match(scope, /32 строк прикладных таблиц/i, 'the 32-table check must state its limited scope');
});

test('live metadata supplement records auth, buckets, triggers and active schedules without claiming file inventory', () => {
  assert.match(liveMetadata, /Схема Supabase `auth` \| 27 таблиц/);
  assert.match(liveMetadata, /Схема Storage \| 10 внутренних таблиц/);
  assert.match(liveMetadata, /Storage buckets \| 7/);
  assert.match(liveMetadata, /Прикладные триггеры \| 22 привязки/);
  assert.match(liveMetadata, /`cron\.job` \| 8 активных расписаний/);
  assert.match(liveMetadata, /Политики `storage\.objects` \| 17/);
  const authNames = liveMetadata.split('## Таблицы `auth` — 27')[1]?.split('```text\n')[1]?.split('\n```')[0] ?? '';
  assert.equal((authNames.match(/^auth\.[a-z0-9_]+$/gm) ?? []).length, 27);
  const buckets = liveMetadata.split('## Storage buckets — 7')[1]?.split('\n## ')[0] ?? '';
  assert.equal((buckets.match(/^\| `[^`]+` \| \d+ MiB \|$/gm) ?? []).length, 7);
  assert.match(liveMetadata, /Список Storage objects, полный текст `cron\.job\.command`/);
});

test('active source cron jobs are reconciled and undocumented behavior stays blocked', () => {
  const liveSection = cronCoverage.split('## Live read-only сверка cron в Supabase FAM — 5 декабря 2026')[1] ?? '';
  const entries = rows(liveSection, /^\|\s*`([a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|/);
  assert.equal(entries.length, 8, 'all eight active live source jobs need a RU disposition');
  assert.deepEqual(entries.map(row => row.name).sort(), [
    'fam-agent-coder-task-producer',
    'fam-agent-orchestrator-daily-digest',
    'fam-agent-school-daily-report',
    'fam-agent-site-error-audit',
    'fam-agent-technical-system-health',
    'fam-agent-worker-every-5-minutes',
    'fam-listing-image-moderation-every-minute',
    'hide-old-listings',
  ].sort());
  assert.match(liveSection, /`hide-old-listings`[^\n]*`active → hidden`[^\n]*30 дней/);
  assert.match(liveSection, /До человеческого решения[^\n]*не реализовывать/);
  assert.match(liveSection, /Полный текст source command не выводился/);
});
