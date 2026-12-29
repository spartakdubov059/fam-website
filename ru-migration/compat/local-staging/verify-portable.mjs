import { createHash } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

try {
  const root = await realpath(process.cwd());
  const manifest = JSON.parse(await readFile(resolve(root, '.portable-manifest.json'), 'utf8'));
  const revision = (await readFile(resolve(root, '.local-preview-revision'), 'utf8')).trim();
  if (!/^[a-f0-9]{40}$/.test(revision) || manifest.revision !== revision
      || !manifest.files || Array.isArray(manifest.files) || typeof manifest.files !== 'object') throw Error();
  const entries = Object.entries(manifest.files);
  if (!entries.length || entries.length > 20000) throw Error();
  for (const [name, digest] of entries) {
    if (!/^ru-migration\/(app\/(backend|web)|compat)\//.test(name)
        || name.split('/').some(part => !part || part === '.' || part === '..')
        || name.includes('\\') || !/^[a-f0-9]{64}$/.test(digest)) throw Error();
    const file = resolve(root, name);
    if (!(await lstat(file)).isFile() || !(await realpath(file)).startsWith(root + sep)) throw Error();
    if (createHash('sha256').update(await readFile(file)).digest('hex') !== digest) throw Error();
  }
  console.log('Исходники проверены:', revision, entries.length);
} catch {
  console.error('PORTABLE_PACKAGE_INVALID');
  process.exitCode = 1;
}
