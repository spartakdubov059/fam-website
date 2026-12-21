import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readlink,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {linkPinnedLocalModules} from './smoke-yandex-function-package.mjs';

test('package smoke fallback links only exact versions from an explicitly supplied local dependency tree',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fam-ru-ycf-local-deps-'));
 try{
  const packageDir=path.join(root,'package'),modules=path.join(root,'modules'),moduleDir=path.join(modules,'sample-dep');
  await mkdir(packageDir);await mkdir(moduleDir,{recursive:true});
  const dependencies={'sample-dep':'1.2.3'};
  await writeFile(path.join(packageDir,'package.json'),JSON.stringify({dependencies}));
  await writeFile(path.join(packageDir,'package-lock.json'),JSON.stringify({packages:{'':{dependencies}}}));
  await writeFile(path.join(moduleDir,'package.json'),JSON.stringify({name:'sample-dep',version:'1.2.3'}));
  await linkPinnedLocalModules(packageDir,modules);
  assert.equal(await readlink(path.join(packageDir,'node_modules')),modules);
  const mismatchedDir=path.join(root,'mismatch'),mismatchedPackage=path.join(root,'mismatch-package');
  await mkdir(mismatchedDir);await mkdir(mismatchedPackage);
  await writeFile(path.join(mismatchedPackage,'package.json'),JSON.stringify({dependencies}));
  await writeFile(path.join(mismatchedPackage,'package-lock.json'),JSON.stringify({packages:{'':{dependencies}}}));
  await assert.rejects(linkPinnedLocalModules(mismatchedPackage,mismatchedDir),/ENOENT/);
  const wrongVersion=path.join(mismatchedDir,'sample-dep');await mkdir(wrongVersion);
  await writeFile(path.join(wrongVersion,'package.json'),JSON.stringify({name:'sample-dep',version:'1.2.4'}));
  await assert.rejects(linkPinnedLocalModules(mismatchedPackage,mismatchedDir),/version mismatch/);
 }finally{await rm(root,{recursive:true,force:true});}
});
