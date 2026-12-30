import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('portable launcher checks Rosetta before installing dependencies', { skip:process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'volna-launch-'));
  try {
    const scripts = join(root, 'ru-migration/compat/local-staging'), bin = join(root, 'bin');
    await mkdir(scripts, { recursive:true }); await mkdir(bin);
    const outer = await readFile(new URL('../../../compat/local-staging/portable-launch.command', import.meta.url));
    const inner = await readFile(new URL('../../../compat/local-staging/Запустить стенд.command', import.meta.url));
    await writeFile(join(root, 'launcher.command'), outer);
    await writeFile(join(scripts, 'Запустить стенд.command'), inner);
    const executable = async (name, body) => writeFile(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode:0o755 });
    await executable('node', 'exit 0');
    await executable('npm', 'echo called >> "$TEST_NPM_LOG"');
    await executable('podman', 'case "$*" in *"machine inspect"*) echo "$TEST_ROSETTA";; *) exit 1;; esac');
    const env = { ...process.env, FAM_RU_NODE_BIN:bin, FAM_RU_PODMAN_CONNECTION:'test-machine',
      FAM_RU_STAGING_HTTP_PORT:'65431', FAM_RU_STAGING_YDB_PORT:'65432', TEST_NPM_LOG:join(root,'npm.log') };
    const run = (rosetta, args) => spawnSync('/bin/bash', [join(root,'launcher.command'), ...args],
      { env:{ ...env, TEST_ROSETTA:rosetta }, encoding:'utf8', timeout:15000 });
    assert.equal(run('false', []).status, 1);
    assert.equal(run('true', ['--check']).status, 0);
    await assert.rejects(access(env.TEST_NPM_LOG));
  } finally { await rm(root, { recursive:true, force:true }); }
});
