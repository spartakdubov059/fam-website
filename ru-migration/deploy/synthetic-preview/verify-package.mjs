import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Checks archive contents after extraction. Authenticity requires a separately
// trusted SHA-256 of the ZIP; a manifest inside the ZIP cannot establish it.
export async function verifyPreviewPackage(root) {
  const manifestPath = path.join(root, 'preview-manifest.json');
  const info = await lstat(manifestPath);
  if (!info.isFile() || info.size > 2_000_000) throw Error('INVALID_MANIFEST');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.version !== 1 || !/^[a-f0-9]{40}$/.test(manifest.revision || '')
      || !manifest.files || Array.isArray(manifest.files) || typeof manifest.files !== 'object')
    throw Error('INVALID_MANIFEST');
  const entries = Object.entries(manifest.files);
  if (!entries.length || entries.length > 10000) throw Error('INVALID_MANIFEST');
  const expected = new Map(entries);
  for (const [name, digest] of entries) {
    if (!name || name.split('/').some(part => !part || part === '.' || part === '..')
        || name.includes('\\') || !/^[a-f0-9]{64}$/.test(digest)) throw Error('INVALID_MANIFEST');
  }
  async function visit(directory, prefix = '') {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (name === 'preview-manifest.json') continue;
      // Dependencies installed by npm are outside the source manifest.
      if (name === 'app/backend/node_modules' && item.isDirectory()) continue;
      const full = path.join(directory, item.name);
      if (item.isDirectory()) { await visit(full, name + '/'); continue; }
      if (!item.isFile() || !expected.has(name)) throw Error('UNEXPECTED_PACKAGE_ENTRY');
      const actual = createHash('sha256').update(await readFile(full)).digest('hex');
      if (actual !== expected.get(name)) throw Error('PACKAGE_HASH_MISMATCH');
      expected.delete(name);
    }
  }
  await visit(root);
  if (expected.size) throw Error('PACKAGE_FILE_MISSING');
  return { revision: manifest.revision, files: entries.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log('Пакет проверен', JSON.stringify(await verifyPreviewPackage(process.cwd()))); }
  catch { console.error('Проверка пакета не пройдена. Запуск остановлен.'); process.exitCode = 1; }
}
