import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const script=fileURLToPath(new URL('../../scripts/prepare-auth-package.mjs',import.meta.url));
test('package preserves static snapshot and includes isolated function with hashes',()=>{
 const t=mkdtempSync(join(tmpdir(),'auth-package-'));try{const src=join(t,'input'),out=join(t,'output');mkdirSync(src);writeFileSync(join(src,'index.html'),'synthetic');writeFileSync(join(src,'fam-domain-health.json'),'{}');
 mkdirSync(join(src,'tests'));writeFileSync(join(src,'tests/private.mjs'),'synthetic');
 const r=spawnSync(process.execPath,[script,src,out,'a'.repeat(24)],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(readFileSync(join(out,'site/index.html'),'utf8'),'synthetic');assert.ok(existsSync(join(out,'functions/wave-auth.mjs')));assert.match(readFileSync(join(out,'functions/wave-auth.mjs'),'utf8'),/FAM_AUTH_PROXY_ENABLED/);assert.equal(existsSync(join(out,'site/tests/private.mjs')),false);const m=JSON.parse(readFileSync(join(out,'manifest.json')));assert.deepEqual(m.excluded,['tests/private.mjs']);assert.equal(m.baselineDeployId,'a'.repeat(24));assert.equal(m.files.length,4);assert.ok(m.files.every(x=>/^[a-f0-9]{64}$/.test(x.sha256)));
 }finally{rmSync(t,{recursive:true,force:true})}
});
test('rejects snapshot redirects or an existing destination',()=>{const t=mkdtempSync(join(tmpdir(),'auth-package-'));try{const src=join(t,'input'),out=join(t,'output');mkdirSync(src);writeFileSync(join(src,'index.html'),'x');writeFileSync(join(src,'fam-domain-health.json'),'{}');writeFileSync(join(src,'_redirects'),'existing');let r=spawnSync(process.execPath,[script,src,out,'a'.repeat(24)],{encoding:'utf8'});assert.notEqual(r.status,0);assert.equal(existsSync(out),false);}finally{rmSync(t,{recursive:true,force:true})}});
