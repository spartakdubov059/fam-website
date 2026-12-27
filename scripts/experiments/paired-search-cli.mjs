import { loadSnapshot } from './test-link-search.mjs';
import { preparePaired, suggestPairs } from './paired-search.mjs';
import { prepareSqlPairs, suggestSqlPairs } from './sql-paired-search.mjs';

// Explicit, read-only local experiment. Never selects or skips CI checks.
const args = process.argv.slice(2);
const sql = args[0] === '--sql';
if (sql) args.shift();
const [revision, ...terms] = args;
const query = terms.join(' ').trim();
if (!revision || !/^(?:HEAD|[a-f0-9]{40})$/.test(revision) || !query || query.length > 500) {
  console.error('Укажите [--sql] HEAD или полный SHA и короткое описание задачи.');
  process.exitCode = 1;
} else {
  try {
    const snapshot = loadSnapshot(revision);
    const result = sql ? suggestSqlPairs(prepareSqlPairs(snapshot.files), query) :
      suggestPairs(preparePaired(snapshot.files), query);
    console.log(JSON.stringify({
      revision: snapshot.sha, mode: sql ? 'sql_experiment' : 'paired', advisory: true,
      warning: 'Связи статические. Полный набор обязательных проверок сохраняется.',
      ...result,
    }, null, 2));
  } catch {
    console.error('Не удалось прочитать ревизию или построить индекс.');
    process.exitCode = 1;
  }
}
