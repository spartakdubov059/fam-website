import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.dirname(ROOT);
const MAX_DIRECT_UPLOAD_BYTES = 3.5 * 1024 * 1024;
const MAX_STORAGE_UPLOAD_BYTES = 128 * 1024 * 1024;
// Explicit additions for the current uncommitted migration work. Other untracked
// workspace files are never packaged. Once committed, normal tracked discovery applies.
const APPROVED_ADDITIONS = new Set([
  'backend/auth/legacy-supabase-jwks.mjs', 'backend/auth/legacy-supabase-link-proof.mjs',
  'backend/check-ru-pr-evidence.mjs', 'backend/schema/55_agent_idea_nullable_index_rebuild.yql',
  'backend/services/legacy-link-challenge.mjs', 'backend/services/legacy-link-http.mjs',
  'backend/services/ru-pr-check-evidence.mjs', 'backend/services/ru-pr-check-worker.mjs',
  'web/legacy-account-link.js', 'web/winter-atmosphere.js', 'web/winter-season.js',
  'web/assets/volna-mark.svg', 'web/assets/volna-permanent.webp',
  ...[1,2,3,4,5,6,7,8,10,11,12].map(n=>'web/assets/volna-banner-'+String(n).padStart(2,'0')+'.jpg'),
  ...['wide-new','tablet','mobile','day-wide','day-tablet','day-mobile'].map(n=>'web/assets/winter-fairytale-'+n+'.webp'),
]);
const EXCLUDED_DIRS = new Set(['node_modules', 'test', '.git']);
const EXCLUDED_FILES = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|log))$/i;

async function assetHashes(migrationRoot = ROOT) {
  const hashes = new Map();
  for (const [file, prefix, key] of [
    ['volna-banner-source-manifest.json','web/assets/','git_blobs'],
    ['volna-winter-source-manifest.json','web/assets/','files'],
    ['volna-winter-campaign-manifest.json','web/assets/winter/','files'],
  ]) {
    const manifest = JSON.parse(await readFile(path.join(migrationRoot, 'compat', file), 'utf8'));
    for (const [name, entry] of Object.entries(manifest[key])) {
      const digest = typeof entry === 'string' ? entry : entry.git_blob;
      if (!/^[a-z0-9][a-z0-9.-]*$/i.test(name) || !/^[a-f0-9]{40}$/.test(digest))
        throw new Error('invalid asset manifest');
      hashes.set(prefix + name, digest);
    }
  }
  return hashes;
}

async function listApprovedAppFiles(hashes) {
  const args = ['ls-files', '-z'];
  const scopes = ['--', 'ru-migration/app/backend', 'ru-migration/app/web'];
  const options = { cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024 };
  const tracked = await execFileAsync('git', [...args, '--cached', ...scopes], options);
  const extra = await execFileAsync('git', [...args, '--others', '--exclude-standard', ...scopes], options);
  const approved = extra.stdout.split('\0').filter(repoPath => {
    const relative = repoPath.slice('ru-migration/app/'.length);
    return APPROVED_ADDITIONS.has(relative) || hashes.has(relative);
  });
  return [...new Set([...tracked.stdout.split('\0'), ...approved].filter(Boolean))];
}

async function copyTrackedTree(source, target, trackedPaths, hashes, repoRoot = REPO_ROOT) {
  for (const repoPath of trackedPaths) {
    const input = path.resolve(repoRoot, repoPath);
    const relative = path.relative(source, input);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) continue;
    const segments = relative.split(path.sep);
    const filename = segments.at(-1);
    if (segments.some(segment => EXCLUDED_DIRS.has(segment))
        || filename === 'package.json' || filename === 'package-lock.json' || EXCLUDED_FILES.test(filename)) continue;
    const info = await lstat(input);
    if (info.isSymbolicLink()) throw new Error(`refusing to package symbolic link: ${repoPath}`);
    if (!info.isFile()) continue;
    const expected = hashes.get(repoPath.slice('ru-migration/app/'.length));
    if (expected) {
      const bytes = await readFile(input);
      const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      if (actual !== expected) throw new Error(`asset digest mismatch: ${repoPath}`);
    }
    const destination = path.join(target, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(input, destination);
  }
}

async function exists(file) {
  try { await stat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function packageFunction(outputPath, { delivery = 'direct', revision } = {}) {
  if (!['direct', 'storage'].includes(delivery)) throw new TypeError('invalid delivery mode');
  if (!outputPath) throw new TypeError('pass a destination ZIP path; existing files are never overwritten');
  const output = path.resolve(outputPath);
  if (await exists(output)) throw new Error('destination already exists; choose a new path');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fam-ru-ycf-'));
  const stage = path.join(temp, 'package');
  try {
    await mkdir(path.join(stage, 'app'), { recursive: true });
    let sourceRoot = REPO_ROOT, commit = null;
    let trackedPaths;
    if (revision !== undefined) {
      if (typeof revision !== 'string' || !revision) throw new TypeError('invalid revision');
      const resolved = await execFileAsync('git', ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}'], { cwd: REPO_ROOT });
      commit = resolved.stdout.trim();
      if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('invalid resolved revision');
      const scopes = ['ru-migration/app/backend', 'ru-migration/app/web'];
      const manifests = ['volna-banner-source-manifest.json', 'volna-winter-source-manifest.json',
        'volna-winter-campaign-manifest.json'].map(name => 'ru-migration/compat/' + name);
      const listing = await execFileAsync('git', ['ls-tree', '-r', '-z', '--name-only', commit, '--', ...scopes],
        { cwd: REPO_ROOT, maxBuffer: 8 * 1024 * 1024 });
      trackedPaths = listing.stdout.split('\0').filter(Boolean);
      sourceRoot = path.join(temp, 'source');
      await mkdir(sourceRoot);
      const tar = path.join(temp, 'source.tar');
      await execFileAsync('git', ['archive', '--format=tar', '--output=' + tar, commit, '--', ...scopes, ...manifests], { cwd: REPO_ROOT });
      await execFileAsync('tar', ['-xf', tar, '-C', sourceRoot]);
    }
    const migrationRoot = path.join(sourceRoot, 'ru-migration');
    const hashes = await assetHashes(migrationRoot);
    trackedPaths ??= await listApprovedAppFiles(hashes);
    await copyTrackedTree(path.join(migrationRoot, 'app/backend'), path.join(stage, 'app/backend'), trackedPaths, hashes, sourceRoot);
    await copyTrackedTree(path.join(migrationRoot, 'app/web'), path.join(stage, 'app/web'), trackedPaths, hashes, sourceRoot);

    const sourcePackage = JSON.parse(await readFile(path.join(migrationRoot, 'app/backend/package.json'), 'utf8'));
    const packageJson = {
      name: 'fam-ru-yandex-function', private: true, type: 'module', engines: sourcePackage.engines,
      dependencies: sourcePackage.dependencies,
    };
    await writeFile(path.join(stage, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n', { flag: 'wx' });
    const lock = JSON.parse(await readFile(path.join(migrationRoot, 'app/backend/package-lock.json'), 'utf8'));
    lock.name = packageJson.name;
    lock.packages[''].name = packageJson.name;
    await writeFile(path.join(stage, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n', { flag: 'wx' });
    await writeFile(path.join(stage, 'index.cjs'), "'use strict';\nexports.handler = async (event, context) => {\n  const mod = await import('./app/backend/yandex-function.mjs');\n  return mod.handler(event, context);\n};\n", { flag: 'wx' });
    await writeFile(path.join(stage, 'timer.cjs'), "'use strict';\nexports.handler = async (event, context) => {\n  void context;\n  const mod = await import('./app/backend/yandex-function-timer.mjs');\n  return mod.handler(event);\n};\n", { flag: 'wx' });

    const archive = path.join(temp, 'function.zip');
    await execFileAsync('zip', ['-q', '-r', archive, '.'], { cwd: stage, maxBuffer: 1024 * 1024 });
    await execFileAsync('unzip', ['-tq', archive], { maxBuffer: 1024 * 1024 });
    const { stdout } = await execFileAsync('unzip', ['-Z1', archive], { maxBuffer: 1024 * 1024 });
    const names = stdout.split('\n').filter(Boolean);
    if (names.some(name => /(^|\/)(?:node_modules|test|\.git)(?:\/|$)|(^|\/)\.env(?:\.|$)|\.(?:pem|key)$/i.test(name))) {
      throw new Error('archive includes excluded test, dependency, or secret material');
    }
    const bytes = (await stat(archive)).size;
    const limit = delivery === 'storage' ? MAX_STORAGE_UPLOAD_BYTES : MAX_DIRECT_UPLOAD_BYTES;
    if (bytes > limit) throw new Error(`archive is ${bytes} bytes; ${delivery} upload ceiling is ${limit} bytes`);
    await mkdir(path.dirname(output), { recursive: true });
    await copyFile(archive, output, fsConstants.COPYFILE_EXCL);
    return { output, bytes, files: names.length, delivery, entrypoints: ['index.handler', 'timer.handler'], runtime: 'nodejs22',
      ...(commit ? { revision: commit } : {}) };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const revision = process.argv.find(arg => arg.startsWith('--revision='))?.slice('--revision='.length);
  packageFunction(process.argv[2], { delivery: process.argv.includes('--storage') ? 'storage' : 'direct', revision }).then(result => {
    console.log(`YCF_PACKAGE_READY ${JSON.stringify(result)}`);
    console.log('Dependencies are pinned by the included package-lock.json; cloud resources were not created.');
  }).catch(error => {
    console.error(`YCF_PACKAGE_FAILED ${error.message}`);
    process.exitCode = 1;
  });
}

export { packageFunction };
