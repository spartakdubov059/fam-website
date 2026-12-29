#!/usr/bin/env bash
# Creates a new loopback-only synthetic PostgreSQL cluster. Never connects to an
# existing database. Retains the stopped temporary cluster and logs for review.
set -euo pipefail
mode="${1:-export}"
[[ "$#" -le 1 && ( "$mode" == export || "$mode" == suite ) ]] || {
  echo "Usage: bash run-local-postgres-export-rehearsal.sh [export|suite]" >&2; exit 1;
}
cd "$(dirname "$0")/../.."
: "${PG_BIN:?Set PG_BIN to the PostgreSQL 16 binary directory}"
[[ "$PG_BIN" = /* && -x "$PG_BIN/initdb" && -x "$PG_BIN/pg_ctl" ]] || {
  echo "PG_BIN must be an absolute PostgreSQL binary directory" >&2; exit 1;
}
node --input-type=module -e '
  import {createServer} from "node:net";
  await new Promise((ok,fail)=>{const s=createServer();s.once("error",fail);s.listen(55432,"127.0.0.1",()=>s.close(ok))});
'
[[ -d ru-migration/compat/node_modules/pg ]] || {
  echo "Run npm ci --prefix ru-migration/compat first" >&2; exit 1;
}
dir=$(mktemp -d "${TMPDIR:-/tmp}/volna-pg-export-XXXXXX")
printf '%s\n' 'synthetic-local-only' > "$dir/password"
chmod 600 "$dir/password"
"$PG_BIN/initdb" -D "$dir/data" -U postgres --auth=scram-sha-256 --pwfile="$dir/password" > "$dir/init.log" 2>&1
"$PG_BIN/pg_ctl" -D "$dir/data" -l "$dir/server.log" -o "-h 127.0.0.1 -p 55432 -k $dir" -w start
stop_owned_cluster() { "$PG_BIN/pg_ctl" -D "$dir/data" -m fast -w stop; }
trap stop_owned_cluster EXIT
(cd ru-migration/compat && node --input-type=module -e '
  import pg from "pg";
  const c=new pg.Client({host:"127.0.0.1",port:55432,user:"postgres",password:"synthetic-local-only",database:"postgres"});
  await c.connect(); try {await c.query("CREATE DATABASE synthetic_famru");} finally {await c.end();}
')
if [[ "$mode" == suite ]]; then
  env -i PATH="$PATH" FAM_RU_SYNTHETIC_OWNED_PG=1 \
    bash ru-migration/compat/run-synthetic-postgres.sh > "$dir/rehearsal.log" 2>&1 || {
    tail -45 "$dir/rehearsal.log" >&2; exit 1;
  }
else
  env -i PATH="$PATH" FAM_RU_SYNTHETIC_POSTGRES=1 \
    node ru-migration/compat/integration-complete-minimal-export-postgres.mjs > "$dir/rehearsal.log" 2>&1 || {
    tail -45 "$dir/rehearsal.log" >&2; exit 1;
  }
fi
tail -8 "$dir/rehearsal.log"
echo "Synthetic evidence directory: $dir"
