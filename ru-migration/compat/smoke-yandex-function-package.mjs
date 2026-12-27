import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

async function linkPinnedLocalModules(packageDir, nodeModulesDirectory) {
  const packageJson=JSON.parse(await readFile(path.join(packageDir,'package.json'),'utf8'));
  const lock=JSON.parse(await readFile(path.join(packageDir,'package-lock.json'),'utf8'));
  const sortedEntries=value=>Object.entries(value??{}).sort(([a],[b])=>a.localeCompare(b));
  if(JSON.stringify(sortedEntries(packageJson.dependencies))!==JSON.stringify(sortedEntries(lock.packages?.['']?.dependencies)))
    throw new Error('package manifest and lockfile dependencies do not match');
  const source=path.resolve(nodeModulesDirectory);
  for(const [name,version] of Object.entries(packageJson.dependencies??{})){
    if(typeof version!=='string'||!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
      ||!/^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+$/.test(name))throw new Error('packaged dependencies must use exact safe package names and versions');
    const installed=JSON.parse(await readFile(path.join(source,name,'package.json'),'utf8'));
    if(installed.version!==version)throw new Error(`local dependency version mismatch for ${name}`);
  }
  await symlink(source,path.join(packageDir,'node_modules'),process.platform==='win32'?'junction':'dir');
}

async function smokePackage(archive,{nodeModulesDirectory=process.env.FAM_RU_SMOKE_NODE_MODULES}={}) {
  if (!archive) throw new TypeError('pass a Yandex Function package ZIP path');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fam-ru-ycf-smoke-'));
  try {
    const packageDir = path.join(temp, 'package');
    await mkdir(packageDir);
    await execFileAsync('unzip', ['-q', path.resolve(archive), '-d', packageDir]);
    try{
      await execFileAsync(npm, ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: packageDir, maxBuffer: 4 * 1024 * 1024,
      });
    }catch(error){
      if(error.code!=='ENOENT'||!nodeModulesDirectory)throw error;
      await linkPinnedLocalModules(packageDir,nodeModulesDirectory);
    }

    const script = String.raw`
      const assert = require('node:assert/strict');
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const http = require('./index.cjs');
      const timer = require('./timer.cjs');
      (async () => {
        const version = 'a'.repeat(20);
        const invoke = (event) => http.handler({ ...event,
          requestContext: { apiGateway: { operationContext: { expectedFunctionVersionId: version } } }
        }, { functionVersion: version });
        const unbound = await http.handler({ httpMethod: 'GET', path: '/', headers: {} }, {});
        assert.equal(unbound.statusCode, 503, 'unbound function invocation must fail closed');
        const response = await invoke({ httpMethod: 'GET', path: '/', headers: {}, body: '' });
        assert.equal(response.statusCode, 200);
        assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
        assert.match(response.body, /<title>Волна — Свои рядом<\/title>/);
        assert.match(response.body, /winter-season\.js/);
        const season = await invoke({httpMethod:'GET',path:'/winter-season.js',headers:{}});
        assert.equal(season.statusCode,200);
        assert.match(season.body,/mountWinterSeason/);
        const image = await invoke({httpMethod:'GET',path:'/assets/winter/fairytale-banner-original-1.webp',headers:{}});
        assert.equal(image.statusCode,200);
        assert.equal(image.isBase64Encoded,true);
        const bytes = Buffer.from(image.body,'base64');
        assert.equal(bytes.toString('ascii',0,4),'RIFF');
        assert.equal(bytes.toString('ascii',8,12),'WEBP');
        // Verify the actual packaged static responses, including binary
        // encoding. Follow the entry page's references so omitted files fail
        // even when they are absent from the archive directory itself.
        const root = path.resolve('app/web');
        async function filesIn(dir) {
          const entries = await fs.readdir(dir, { withFileTypes: true });
          const files = [];
          for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) files.push(...await filesIn(file));
            else if (entry.isFile() && /\.(?:html|js|css|webmanifest|svg|webp|png|jpe?g|ico)$/i.test(file)) files.push(file);
          }
          return files;
        }
        const files = await filesIn(root);
        assert.ok(files.length > 30, 'unexpectedly small web package');
        for (const file of files) {
          const url = '/' + path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
          const actual = await invoke({ httpMethod: 'GET', path: url, headers: {} });
          assert.equal(actual.statusCode, 200, url);
          const body = actual.isBase64Encoded ? Buffer.from(actual.body, 'base64') : Buffer.from(actual.body);
          assert.ok(body.equals(await fs.readFile(file)), 'incorrect packaged response: ' + url);
          assert.equal(actual.headers['x-content-type-options'], 'nosniff', url);
        }
        const references = [...response.body.matchAll(/(?:src|href)="(\/(?!\/)[^"#?]+)(?:[?#][^"]*)?"/g)]
          .map(match => match[1]);
        for (const url of new Set(references)) {
          const actual = await invoke({ httpMethod: 'GET', path: url, headers: {} });
          assert.equal(actual.statusCode, 200, 'missing entry-page resource: ' + url);
        }
        const health = await invoke({ httpMethod: 'GET', path: '/api/health', headers: {} });
        assert.equal(health.statusCode, 503, 'unconfigured package must not claim readiness');
        const head = await invoke({ httpMethod: 'HEAD', path: '/shell.css', headers: {} });
        assert.equal(head.statusCode, 200);
        assert.equal(head.body, '');
        const css = await invoke({ httpMethod: 'GET', path: '/shell.css', headers: {} });
        const cached = await invoke({ httpMethod: 'GET', path: '/shell.css',
          headers: { 'if-none-match': css.headers.etag } });
        assert.equal(cached.statusCode, 304);
        assert.equal(cached.body, '');
        await assert.rejects(timer.handler({ messages: [] }, {}), /invalid timer configuration/);
        console.log('PACKAGED_YCF_ENTRYPOINTS_PASS http=200 timer=fail-closed');
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('FAM_RU_')) delete env[key];
    const { stdout } = await execFileAsync(process.execPath, ['-e', script], {
      cwd: packageDir, env, maxBuffer: 1024 * 1024,
    });
    assert.match(stdout, /PACKAGED_YCF_ENTRYPOINTS_PASS http=200 timer=fail-closed/);
    return stdout.trim();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  smokePackage(process.argv[2]).then(result => console.log(result)).catch(error => {
    console.error(`PACKAGED_YCF_ENTRYPOINTS_FAILED ${error.message}`);
    process.exitCode = 1;
  });
}

export { linkPinnedLocalModules, smokePackage };
