#!/usr/bin/env python3
"""Replay the trusted staff workflow's SQL subset in a new local cluster.

Requires locally installed PostgreSQL binaries and Node. Never connects to an
existing database. The temporary cluster and logs are retained for inspection.
Run only from a reviewed repository checkout.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", required=True, type=Path)
    parser.add_argument("--psql", required=True, type=Path)
    parser.add_argument("--client-library-path", default="")
    parser.add_argument("--locale", default="en_US.UTF-8")
    parser.add_argument("--deno", type=Path)
    parser.add_argument("--deno-cache", type=Path)
    parser.add_argument("--replay-log", type=Path,
                        help="Output of a trusted successful canonical Qwen evidence replay")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    full = any((args.deno, args.deno_cache, args.replay_log))
    if full and not all((args.deno, args.deno_cache, args.replay_log)):
        parser.error("--deno, --deno-cache and --replay-log must be supplied together")
    replay = {}
    if full:
        log = args.replay_log.read_text()
        markers = re.findall(r"^FAM_QWEN_EVIDENCE_(SHA|COMMIT)=([^\r\n]+)$",
                             log, re.MULTILINE)
        if len(markers) != 2 or not re.search(r"^FAM_QWEN_EVIDENCE_REPLAY_PASSED$", log, re.MULTILINE):
            raise SystemExit("Invalid replay log")
        values = dict(markers)
        fixture = (root / "tests/fixtures/fam-qwen-photo-status-proof.patch.b64").read_text().strip()
        digest = hashlib.sha256(base64.b64decode(fixture, validate=True)).hexdigest()
        if values.get("SHA") != digest or not re.fullmatch(r"[a-f0-9]{40}", values.get("COMMIT", "")):
            raise SystemExit("Replay evidence does not match the canonical fixture")
        replay = {"FAM_REPLAY_QA_SHA": digest, "FAM_REPLAY_QA_COMMIT": values["COMMIT"]}
    pg, psql = args.pg_bin.resolve(), args.psql.resolve()
    node = shutil.which("node")
    if not node or not all(p.is_file() for p in (pg / "initdb", pg / "pg_ctl", psql)):
        raise SystemExit("Local PostgreSQL and Node binaries are required")

    workflow = (root / ".github/workflows/fam-owner-staff-integration.yml").read_text()
    workflow = workflow.split("name: Изолированное воспроизведение очереди", 1)[1]
    commands = []
    for line in workflow.replace("\\\n", "").splitlines():
        line = line.strip()
        if line.startswith("psql -v ON_ERROR_STOP=1"):
            parts = shlex.split(line.split(" | ", 1)[0])[1:]
            i = 0
            while i < len(parts):
                part = parts[i]
                if i + 1 >= len(parts):
                    raise SystemExit("Unexpected SQL arguments")
                if part == "-f":
                    path = parts[i + 1]
                    if path != "/tmp/fam-owner-request-inbox-enable.sql" and not re.fullmatch(
                            r"(tests/sql|supabase/migrations)/[a-zA-Z0-9_-]+\.sql", path):
                        raise SystemExit("Unexpected SQL path")
                elif part == "-c" and parts[i + 1] != (
                        "insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111')"):
                    raise SystemExit("Unexpected SQL statement")
                elif part not in ("-c", "-f") and not (
                        part == "-v" and parts[i + 1] == "ON_ERROR_STOP=1"):
                    raise SystemExit("Unexpected SQL option")
                i += 2
            commands.append(("sql", parts))
        elif line in (
            "FAM_DISPOSABLE_DB_TEST=1 node tests/integration/fam-owner-code-dispatch-rehearsal.mjs",
            "FAM_DISPOSABLE_DB_TEST=1 node tests/integration/fam-owner-worker-handoff-rehearsal.mjs",
            "FAM_DISPOSABLE_DB_TEST=1 bash tests/integration/fam-worker-recovery-concurrency.sh",
            "FAM_DISPOSABLE_DB_TEST=1 python3 tests/sql/qwen-coder-claim-concurrency.py",
        ):
            commands.append(("integration", shlex.split(line)[1:]))
        elif full and line.startswith("FAM_REPLAY_QA_SHA="):
            if "deno test" in line and "fam-staff-disposable-rehearsal.ts" in line:
                commands.append(("edge", []))
            elif "node tests/integration/fam-owner-lifecycle-rehearsal.mjs" in line:
                commands.append(("lifecycle", ["node", "tests/integration/fam-owner-lifecycle-rehearsal.mjs"]))
    if len(commands) < 20 or sum(kind == "integration" for kind, _ in commands) != 4:
        raise SystemExit("Workflow shape changed; review before running")

    temp = Path(tempfile.mkdtemp(prefix="volna-pg-", dir="/tmp"))
    if full:
        shutil.copytree(args.deno_cache, temp / "deno-cache")
    socket = temp / "socket"
    socket.mkdir(mode=0o700)
    bin_dir = temp / "bin"
    bin_dir.mkdir(mode=0o700)
    # The wrapper always chooses the newly created Unix socket, even when a
    # workflow test checks PGHOST=localhost as its disposable-database guard.
    wrapper = bin_dir / "psql"
    wrapper.write_text(
        f"#!{sys.executable}\nimport os, sys\n"
        f"env = dict(os.environ)\n"
        f"lib = {args.client_library_path!r}\n"
        "if lib: env['DYLD_LIBRARY_PATH'] = lib\n"
        f"os.execve({str(psql)!r}, [{str(psql)!r}, '-X', '-h', {str(socket)!r}, *sys.argv[1:]], env)\n"
    )
    wrapper.chmod(0o700)
    enable = temp / "enable.sql"
    enable.write_text((root / "docs/sql/fam-owner-request-inbox-enable.sql").read_text().replace(
        "REPLACE_WITH_OWNER_AUTH_USER_UUID", "11111111-1111-4111-8111-111111111111"))
    base = {"PATH": f"{bin_dir}:{Path(node).parent}:/usr/bin:/bin", "HOME": str(temp),
            "TMPDIR": str(temp), "LANG": args.locale, "LC_ALL": args.locale}
    env = {**base, "PGHOST": "localhost", "PGPORT": "5432", "PGUSER": "postgres",
           "PGDATABASE": "postgres", "PGCONNECT_TIMEOUT": "5", "GITHUB_ACTIONS": "true",
           "FAM_DISPOSABLE_DB_TEST": "1"}
    if full:
        env.update(replay)
        env.update({"DENO_DIR": str(temp / "deno-cache"), "DENO_NO_UPDATE_CHECK": "1",
                    "DENO_NO_PROMPT": "1"})

    def run(command, environment=base, timeout=120):
        return subprocess.run([str(x) for x in command], cwd=root, env=environment,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)

    def checked(command):
        result = run(command)
        if result.returncode:
            raise RuntimeError("local_postgres_setup_failed")

    data = temp / "data"
    checked([pg / "initdb", "-D", data, "-U", "postgres", "--auth=trust",
             "--encoding=UTF8", "--locale=" + args.locale])
    started = False
    completed = []
    try:
        checked([pg / "pg_ctl", "-D", data, "-l", temp / "server.log", "-o",
                 f"-c listen_addresses='' -c unix_socket_directories={socket} -c port=5432",
                 "-w", "start"])
        started = True
        for kind, command in commands:
            if kind == "sql":
                command = [str(enable) if x == "/tmp/fam-owner-request-inbox-enable.sql" else x
                           for x in command]
                result = run([wrapper, *command], env)
                label = "sql:" + ",".join(command[i + 1] for i, x in enumerate(command) if x == "-f")
            elif kind == "edge":
                keys = ("GITHUB_ACTIONS,FAM_DISPOSABLE_DB_TEST,FAM_REPLAY_QA_SHA,FAM_REPLAY_QA_COMMIT,"
                        "PGHOST,PGDATABASE,PGUSER,SUPABASE_URL,SUPABASE_SECRET_KEYS,"
                        "SUPABASE_SERVICE_ROLE_KEY,SUPABASE_SECRET_KEY,FAM_AGENT_WORKER_TOKEN,"
                        "FAM_AGENT_QA_TOKEN,FAM_AGENT_GOVERNANCE_TOKEN,SUPABASE_PUBLISHABLE_KEY,SUPABASE_ANON_KEY")
                result = run([args.deno.resolve(), "test", "--no-lock", "--cached-only",
                              "--allow-run=psql", "--allow-env=" + keys,
                              "tests/edge/fam-staff-disposable-rehearsal.ts"], env)
                label = "integration:edge"
            else:
                result = run(command, env)
                label = "integration:" + command[-1]
            if result.returncode:
                raise RuntimeError("rehearsal_failed:" + label)
            completed.append(label)
        from fam_synthetic_restore_rehearsal import rehearse
        restore = rehearse(pg, socket, temp, base)
        print(json.dumps({"passed": True, "steps": len(completed),
                          "scope": "SQL and local integrations" if full else "SQL and selected integrations only",
                          "local_cluster": str(temp), "synthetic_restore": restore}, ensure_ascii=False))
    finally:
        if started:
            stopped = run([pg / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop"])
            if stopped.returncode:
                raise RuntimeError("local_postgres_stop_failed")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
