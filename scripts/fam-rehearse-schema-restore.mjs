// Restore a trusted schema-only archive into a new local PostgreSQL cluster.
// Never connects to a supplied database URL. The private directory is retained.
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, chmodSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

export function verifyArchive(bytes, expected, listing) {
  if (!/^[a-f0-9]{64}$/.test(expected || '') ||
      createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('archive_checksum_mismatch');
  if (/\b(?:TABLE DATA|SEQUENCE SET|BLOBS?|MATERIALIZED VIEW DATA)\b/.test(listing)) throw new Error('archive_contains_data');
}

function main() {
  const [, , archive, checksum] = process.argv;
  if (process.argv.length !== 4 || !archive) throw new Error('trusted_archive_and_sha256_required');
  const stat = statSync(archive);
  if (!stat.isFile() || stat.size > 100_000_000) throw new Error('invalid_archive_size');
  const bytes = readFileSync(archive);
  verifyArchive(bytes, checksum, '');
  const dir = mkdtempSync('/tmp/fam-schema-restore-');
  chmodSync(dir, 0o700);
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: dir };
  if (process.env.FAM_PG_LIBRARY_PATH) env.DYLD_LIBRARY_PATH = process.env.FAM_PG_LIBRARY_PATH;
  function command(name, args) {
    const result = spawnSync(name, args, { env, encoding:'utf8', maxBuffer:16_000_000 });
    if (result.error || result.status !== 0) throw new Error('local_command_failed_' + name);
    return result.stdout;
  }
  const localArchive = join(dir, 'trusted-schema.dump');
  writeFileSync(localArchive, bytes, {mode:0o600, flag:'wx'});
  const listing = command('pg_restore', ['--list', localArchive]);
  verifyArchive(bytes, checksum, listing);
  const data = join(dir, 'data');
  const socketEnv = { ...env, PGHOST:dir, PGPORT:'54821', PGUSER:'postgres', PGDATABASE:'postgres' };
  function localSql(args) {
    const result = spawnSync('psql', ['-X','-v','ON_ERROR_STOP=1',...args], {env:socketEnv, encoding:'utf8', maxBuffer:16_000_000});
    if (result.error || result.status !== 0) throw new Error('local_sql_failed');
    return result.stdout;
  }
  command('initdb', ['-D',data,'-A','trust','-U','postgres','--locale=en_US.UTF-8','--locale-provider=icu','--icu-locale=en-US','-E','UTF8']);
  let startAttempted = false;
  try {
    startAttempted = true;
    command('pg_ctl', ['-D',data,'-l',join(dir,'server.log'),'-o',
      "-c listen_addresses='' -c unix_socket_directories="+dir+" -c unix_socket_permissions=0700 -p 54821",'-w','start']);
    const isolated = localSql(['-At','-c',"select inet_server_addr() is null and current_setting('listen_addresses')='' and current_database()='postgres'"]).trim();
    if (isolated !== 't') throw new Error('local_isolation_failed');
    localSql(['-q','-c','create role anon; create role authenticated; create role service_role bypassrls;']);
    const restored = spawnSync('pg_restore',['--exit-on-error','--dbname=postgres',localArchive],{env:socketEnv,encoding:'utf8',maxBuffer:16_000_000});
    if (restored.error || restored.status !== 0) throw new Error('local_restore_failed');
  } finally {
    if (startAttempted) {
      const status = spawnSync('pg_ctl',['-D',data,'status'],{env,encoding:'utf8'});
      if (status.status === 0) command('pg_ctl',['-D',data,'-m','fast','-w','stop']);
    }
  }
  console.log(JSON.stringify({restored:true,scope:'trusted_schema_only',directory:dir}));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
