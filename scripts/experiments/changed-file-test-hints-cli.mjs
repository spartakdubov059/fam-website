import { loadSnapshot, prepareSearch } from './test-link-search.mjs';
import { changedFileTestHints } from './changed-file-test-hints.mjs';

try {
  const args = process.argv.slice(2);
  const files = [];
  let revision = 'HEAD', query = '';
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!value || value.startsWith('--')) throw Error('invalid_arguments');
    if (key === '--file') files.push(value);
    else if (key === '--revision') revision = value;
    else if (key === '--query') query = value;
    else throw Error('invalid_arguments');
  }
  if (!/^(?:HEAD|[a-f0-9]{40})$/.test(revision) || !files.length || files.length > 2 ||
      query.length > 500) throw Error('invalid_arguments');
  const snapshot = loadSnapshot(revision);
  const result = changedFileTestHints(prepareSearch(snapshot.files), files, query);
  console.log(JSON.stringify({ revision: snapshot.sha, ...result,
    warning: 'Связи статические, покрытие не доказано. Полный CI обязателен.' }, null, 2));
} catch {
  console.error('Укажите один или два разных исходных файла из HEAD или полного SHA.');
  process.exitCode = 1;
}
