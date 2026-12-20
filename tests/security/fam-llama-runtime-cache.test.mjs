import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow=readFileSync(new URL('../../.github/workflows/fam-codex-developer.yml',import.meta.url),'utf8');
const block=workflow.split('      - name: Проверить полноту кэша llama.cpp')[1]?.split('      - name:')[0];
assert.ok(block);
const shell=block.split('        run: |')[1].split('\n').map(l=>l.replace(/^          /,'')).join('\n');

test('cache requires the server implementation and all dependencies', {skip:process.env.FAM_ISOLATED_TEST === '1'},()=>{
  const dir=mkdtempSync(join(tmpdir(),'fam-runtime-test-'));
  try {
    const bin=join(dir,'llama.cpp/build/bin');
    mkdirSync(bin,{recursive:true});
    writeFileSync(join(bin,'llama-server'),'#!/bin/sh\nexit 0\n');
    chmodSync(join(bin,'llama-server'),0o755);
    const run=missing=>{
      const output=join(dir,'github-output');
      writeFileSync(output,'');
      const result=spawnSync('bash',['-c',
        'ldd() { if [[ "$MOCK_MISSING" == 1 ]]; then echo "libmissing.so => not found"; else echo "linked"; fi; };\n'+shell],
        {encoding:'utf8',env:{PATH:process.env.PATH,RUNNER_TEMP:dir,GITHUB_OUTPUT:output,MOCK_MISSING:missing?'1':'0'}});
      assert.equal(result.status,0,result.stderr);
      return {stdout:readFileSync(output,'utf8')};
    };
    assert.match(run(false).stdout,/usable=false/);
    writeFileSync(join(bin,'libllama-server-impl.so'),'synthetic');
    assert.match(run(true).stdout,/usable=false/);
    assert.match(run(false).stdout,/usable=true/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('isolated startup stages and checks both executable and implementation',()=>{
  assert.match(workflow,/sudo install[^\n]*"\$SERVER_IMPL" "\$INFERENCE_SERVER_IMPL"/);
  assert.match(workflow,/for executable in "\$SERVER" "\$SERVER_IMPL"/);
  assert.match(workflow,/for executable in "\$INFERENCE_SERVER" "\$INFERENCE_SERVER_IMPL"/);
  assert.match(workflow,/"\$INFERENCE_SERVER" --version/);
  assert.match(workflow,/env -i[\s\S]*LD_LIBRARY_PATH="\$INFERENCE_HOME"/);
  assert.match(workflow,/steps\.llama-runtime-cache\.outputs\.usable != 'true'/);
});

test('Linux loader rejects a missing real shared library', {skip:process.platform!=='linux' || process.env.FAM_ISOLATED_TEST === '1'},()=>{
  const dir=mkdtempSync(join(tmpdir(),'fam-loader-test-'));
  try {
    const bin=join(dir,'llama.cpp/build/bin');
    mkdirSync(bin,{recursive:true});
    const impl=join(bin,'libllama-server-impl.so');
    writeFileSync(join(dir,'impl.c'),'int synthetic_value(void) { return 7; }\n');
    writeFileSync(join(dir,'main.c'),'extern int synthetic_value(void); int main(void) { return synthetic_value()!=7; }\n');
    const compile=args=>{
      const r=spawnSync('cc',args,{encoding:'utf8'});
      assert.equal(r.status,0,r.stderr);
    };
    compile(['-shared','-fPIC',join(dir,'impl.c'),'-o',impl]);
    compile([join(dir,'main.c'),'-L'+bin,'-lllama-server-impl','-Wl,-rpath,$ORIGIN','-o',join(bin,'llama-server')]);
    const run=()=>{
      const output=join(dir,'github-output');
      writeFileSync(output,'');
      const result=spawnSync('bash',['-c',shell],{encoding:'utf8',
        env:{PATH:process.env.PATH,RUNNER_TEMP:dir,GITHUB_OUTPUT:output}});
      assert.equal(result.status,0,result.stderr);
      return {stdout:readFileSync(output,'utf8')};
    };
    assert.match(run().stdout,/usable=true/);
    renameSync(impl,impl+'.hidden');
    assert.match(run().stdout,/usable=false/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
