import { loadSnapshot } from './test-link-search.mjs';
import { preparePaired, suggestPairs } from './paired-search.mjs';

// Explicit, read-only local experiment. Never selects or skips CI checks.
const [revision, ...terms] = process.argv.slice(2);
const query = terms.join(' ').trim();
if (!revision || !/^(?:HEAD|[a-f0-9]{40})$/.test(revision) || !query || query.length > 500) {
  console.error('Укажите HEAD или полный SHA и короткое описание задачи.');
  process.exitCode = 1;
} else {
  try {
    const snapshot = loadSnapshot(revision);
    const result = suggestPairs(preparePaired(snapshot.files), query);
    console.log(JSON.stringify({
      revision: snapshot.sha, advisory: true,
      warning: 'Связи статические. Полный набор обязательных проверок сохраняется.',
      ...result,
    }, null, 2));
  } catch {
    console.error('Не удалось прочитать ревизию или построить индекс.');
    process.exitCode = 1;
  }
}
