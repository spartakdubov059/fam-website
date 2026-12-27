import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('database monitor tolerates transient failures and stops on a lost VM', () => {
  const result = spawnSync('bash', ['-c', `
    source "$1"
    record_database_probe unknown || exit 1
    record_database_probe false || exit 2
    record_database_probe true || exit 3
    [[ "$database_probe_failures" == 0 ]] || exit 4
    record_database_probe unknown || exit 5
    record_database_probe unknown || exit 6
    if record_database_probe unknown; then exit 7; fi
  `, 'monitor-test', fileURLToPath(new URL('./database-monitor.sh', import.meta.url))], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
