import json, os, re, subprocess, time, uuid
from pathlib import Path
base=Path(__file__).resolve().parent
repo=Path.cwd()/'work/volna-staff-concurrency-snapshot-20261222'
pod=['/opt/podman/bin/podman','--connection','famru-demo-rosetta-20261220']
name='volna-staff-proof-'+uuid.uuid4().hex[:8]
def run(args,data=None):
    return subprocess.run(pod+args,input=data,capture_output=True,timeout=90)
def require(p):
    if p.returncode: raise RuntimeError('isolated_command_failed')
    return p.stdout.decode().strip()
def sql(data):
    return require(run(['exec','-i',name,'psql','-X','-qAt','-h','/tmp','-p','54825','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],data.encode()))
started=False
result={'tree':'4cf5018e42f4ca3d1e286a1f47168ae81380aa97','scope':'synthetic_dispatch_handoff_lifecycle'}
try:
    tree=subprocess.check_output(['git','-C','work/volna-support-handoffs-20261221','rev-parse','4cf5018e42f4ca3d1e286a1f47168ae81380aa97^{tree}']).decode().strip()
    if tree!=result['tree']: raise RuntimeError('tree_mismatch')
    cmd='set -e; initdb -D /tmp/pg-proof --auth=trust --locale=C.UTF-8 >/dev/null 2>&1; pg_ctl -D /tmp/pg-proof -l /dev/null -o "-c listen_addresses= -c unix_socket_directories=/tmp -p 54825" start >/dev/null 2>&1; sleep infinity'
    require(run(['run','-d','--rm','--name',name,'--network','none','--log-driver','none','--memory','1200m','--cpus','1','--security-opt','no-new-privileges','--user','postgres','--entrypoint','/bin/bash','ghcr.io/supabase/postgres:17.6.1.136','-c',cmd]))
    started=True
    for _ in range(40):
        if run(['exec',name,'pg_isready','-h','/tmp','-p','54825']).returncode==0: break
        time.sleep(1)
    else: raise RuntimeError('postgres_not_ready')
    workflow=(repo/'.github/workflows/fam-owner-staff-integration.yml').read_text()
    segment=workflow.split('          psql -v ON_ERROR_STOP=1 -f tests/sql/fam-owner-triage-fixture.sql',1)[1].split('          psql -v ON_ERROR_STOP=1 -f tests/sql/fam-owner-execution-wait-assert.sql',1)[0]
    files=['tests/sql/fam-owner-triage-fixture.sql']+re.findall(r'-f (\S+\.sql)',segment)
    for f in files:
        if not (f.startswith('supabase/migrations/') or f=='tests/sql/fam-owner-advisor-fixture.sql' or f=='tests/sql/fam-owner-triage-fixture.sql'):
            raise RuntimeError('unexpected_fixture')
        sql((repo/f).read_text())
    sql("insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111');")
    shim=base/'bin'
    shim.mkdir(exist_ok=True)
    wrapper=shim/'psql'
    wrapper.write_text('#!/bin/sh\nexec /opt/podman/bin/podman --connection famru-demo-rosetta-20261220 exec -i "$FAM_PROOF_CONTAINER" psql -h /tmp -p 54825 -U postgres -d postgres "$@"\n')
    wrapper.chmod(0o700)
    env=dict(os.environ,PATH=str(shim)+os.pathsep+os.environ['PATH'],PGHOST='127.0.0.1',PGDATABASE='postgres',PGUSER='postgres',FAM_DISPOSABLE_DB_TEST='1',FAM_PROOF_CONTAINER=name)
    sql((repo/"docs/sql/fam-owner-request-inbox-enable.sql").read_text().replace(
        "REPLACE_WITH_OWNER_AUTH_USER_UUID","11111111-1111-4111-8111-111111111111"))
    import hashlib
    env.update(GITHUB_ACTIONS="true", PGHOST="localhost", PGPORT="5432",
        FAM_REPLAY_QA_SHA="38de1e72e69369dd09a474fec94e3dbd843ad788c8080f1b4db0bf4e3ce4188d",
        FAM_REPLAY_QA_COMMIT="a"*40)
    for filename, marker, key in [
        ("fam-owner-code-dispatch-rehearsal.mjs","FAM_OWNER_CODE_DISPATCH_REHEARSAL_PASSED","dispatch"),
        ("fam-owner-worker-handoff-rehearsal.mjs","FAM_OWNER_WORKER_HANDOFF_REHEARSAL_PASSED","staff_handoff"),
        ("fam-owner-lifecycle-rehearsal.mjs","FAM_OWNER_LIFECYCLE_REHEARSAL_PASSED","synthetic_lifecycle")
    ]:
        proc=subprocess.run(["node",str(repo/"tests/integration"/filename)],env=env,capture_output=True,timeout=90)
        result[key]=proc.returncode==0 and marker.encode() in proc.stdout
        if not result[key]: raise RuntimeError(key+"_failed")
    result["success"]=all(result[k] for k in ["dispatch","staff_handoff","synthetic_lifecycle"])

except Exception as e:
    result.update(success=False,error=str(e) if isinstance(e,RuntimeError) else type(e).__name__)
finally:
    if started: run(['stop','--time','15',name])
with (base/'result.json').open('x') as f: json.dump(result,f,indent=2); f.write('\n')
print(json.dumps(result))
raise SystemExit(0 if result.get('success') else 1)
