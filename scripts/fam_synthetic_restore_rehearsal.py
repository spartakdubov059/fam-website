"""Restore a freshly created, socket-only disposable rehearsal cluster. No live DSNs."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import re
import tempfile


def rehearse(pg, socket, directory, env):
    pg, socket, directory = Path(pg), Path(socket), Path(directory)
    if (socket.is_symlink() or not socket.is_dir()
            or socket.parent != directory or not directory.name.startswith("volna-pg-")
            or directory.stat().st_uid != os.getuid()
            or directory.stat().st_mode & 0o077
            or socket.stat().st_mode & 0o077):
        raise RuntimeError("restore_requires_private_disposable_cluster")
    clean = {k: v for k, v in env.items() if not k.startswith(("PG", "SUPABASE", "FAM_", "GITHUB_"))}

    return _rehearse(lambda tool: [str(pg / tool)], str(socket), directory, clean, socket_only=True)


def _rehearse(command, socket, directory, clean, socket_only):
    def run(tool, args, stdin=None):
        p = subprocess.run([*command(tool), *map(str, args)], env=clean, stdin=stdin,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        if p.returncode:
            raise RuntimeError("synthetic_restore_" + tool + "_failed")
        return p.stdout

    def connection(db):
        return ["-h", str(socket), "-p", "5432", "-U", "postgres", "-d", db]

    def sql(db, query):
        return run("psql", [*connection(db), "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c", query]).decode().strip()

    guard = "select inet_server_addr() is null and current_database() = 'postgres'"
    if socket_only:
        guard += " and current_setting('listen_addresses') = ''"
    if sql("postgres", guard) != "t":
        raise RuntimeError("restore_requires_socket_only_server")

    # A storage object is represented by synthetic bytes, not a real Storage download.
    sql("postgres", "create schema fam_restore_probe; create table fam_restore_probe.objects(id integer primary key, body bytea not null); insert into fam_restore_probe.objects values (1, decode('73796e746865746963','hex'))")
    archive = directory / "synthetic-restore.dump"
    fd = os.open(archive, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "wb") as out:
        p = subprocess.run([*command("pg_dump"), *connection("postgres"), "-Fc"],
                           env=clean, stdout=out, stderr=subprocess.PIPE, timeout=120)
    if p.returncode:
        raise RuntimeError("synthetic_dump_failed")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sql("postgres", "create database fam_restore_rehearsal")
    with archive.open("rb") as source:
        run("pg_restore", [*connection("fam_restore_rehearsal"), "--exit-on-error"], stdin=source)

    # Compare every user table, including synthetic auth and private queue data.
    query = """
    create or replace function pg_temp.table_fingerprints() returns jsonb
    language plpgsql as $fn$
    declare r record; n bigint; h text; result jsonb := '{}'::jsonb;
    begin
      for r in select schemaname, tablename from pg_tables
        where schemaname not in ('pg_catalog','information_schema')
          and schemaname not like 'pg_%' order by schemaname, tablename loop
        execute format('select count(*), md5(coalesce(string_agg(x, '','' order by x), '''')) from (select md5(to_jsonb(t)::text) x from %I.%I t) s', r.schemaname,r.tablename) into n,h;
        result := result || jsonb_build_object(r.schemaname || '.' || r.tablename, jsonb_build_array(n,h));
      end loop;
      return result;
    end $fn$;
    select pg_temp.table_fingerprints();
    """
    def tables(db):
        raw = sql(db, query)
        return json.loads(raw.splitlines()[-1])
    before, after = tables("postgres"), tables("fam_restore_rehearsal")
    if before != after or before.get("fam_restore_probe.objects", [0])[0] != 1:
        raise RuntimeError("synthetic_restore_table_mismatch")

    catalog = """
    select md5(coalesce(string_agg(v, E'\\n' order by v), '')) from (
      select 'table:'||n.nspname||'.'||c.relname||':'||c.relrowsecurity||':'||c.relforcerowsecurity||':'||coalesce(c.relacl, acldefault('r',c.relowner))::text v
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_%'
      union all
      select 'policy:'||schemaname||'.'||tablename||':'||policyname||':'||coalesce(qual,'')||':'||coalesce(with_check,'') from pg_policies
      union all
      select 'function:'||n.nspname||'.'||p.proname||':'||pg_get_function_identity_arguments(p.oid)||':'||p.prosecdef||':'||coalesce(p.proacl, acldefault('f',p.proowner))::text||':'||md5(p.prosrc)
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_%'
    ) s
    """
    if sql("postgres", catalog) != sql("fam_restore_rehearsal", catalog):
        raise RuntimeError("synthetic_restore_security_catalog_mismatch")
    return {"passed": True, "tables_compared": len(before), "archive_sha256": digest,
            "security_catalog_matched": True, "scope": "synthetic_database_only",
            "storage_files_and_auth_configuration": "not_tested"}

def ci_rehearse():
    # Only the GitHub-hosted job's disposable PostgreSQL service is accepted.
    container = os.environ.get("FAM_DISPOSABLE_POSTGRES_CONTAINER", "")
    if (os.environ.get("GITHUB_ACTIONS") != "true" or
            os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            not re.fullmatch(r"[a-f0-9]{64}", container)):
        raise RuntimeError("ci_disposable_service_required")
    image = subprocess.check_output(
        ["docker", "inspect", "--format", "{{.Config.Image}}", container], text=True).strip()
    if image != "postgres:17":
        raise RuntimeError("ci_disposable_service_required")
    directory = Path(tempfile.mkdtemp(prefix="volna-restore-", dir=os.environ["RUNNER_TEMP"]))
    # The service is addressed only through docker exec and its local socket.
    clean = {k: os.environ[k] for k in ("PATH", "HOME") if k in os.environ}
    return _rehearse(lambda tool: ["docker", "exec", "-i", container, tool],
                     "/var/run/postgresql", directory, clean, socket_only=False)


if __name__ == "__main__":
    print(json.dumps(ci_rehearse()))
