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
result={'tree':'4cf5018e42f4ca3d1e286a1f47168ae81380aa97','scope':'actual_local_qa_synthetic_github_lifecycle'}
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
    proof=Path.cwd()/"work/volna-staff-bound-qa-20261222"
    candidate="65cbacfd2f3cb4a613210b12a4b0100c3caa422d"
    base_sha="a1a487ba4ce14ff3a22548ab33dc03e08b1ffecd"
    replay=Path.cwd()/"work/volna-staff-replay-guard-20261222/replay.mjs"
    qa=subprocess.run(["node",str(replay),str(Path.cwd()/"work/volna-support-handoffs-20261221"),base_sha,candidate],capture_output=True,timeout=45)
    if qa.returncode: raise RuntimeError("actual_qa_failed")
    evidence=json.loads(qa.stdout)
    if not evidence["qa_passed"] or evidence["candidate"]!=candidate: raise RuntimeError("invalid_qa")
    digest=hashlib.sha256((proof/"candidate.patch").read_bytes()).hexdigest()
    if digest!="3120f561d4c307347433fbd4a278e972c7e9102791691b88e5c99c6a795678df": raise RuntimeError("patch_mismatch")
    env.update(GITHUB_ACTIONS="true",PGHOST="localhost",PGPORT="5432",
      FAM_REPLAY_QA_SHA=digest,FAM_REPLAY_QA_COMMIT=candidate)
    harness=Path.cwd()/"work/volna-staff-qa-checkout-20261222/tests/integration/fam-owner-bound-qa-rehearsal.mjs"
    proc=subprocess.run(["node",str(harness)],env=env,capture_output=True,timeout=90)
    result.update(actual_qa=True,candidate=candidate,patch_sha256=digest,
      synthetic_lifecycle=proc.returncode==0 and b"FAM_OWNER_LIFECYCLE_REHEARSAL_PASSED" in proc.stdout)
    if not result["synthetic_lifecycle"]: raise RuntimeError("lifecycle_failed")
    result["success"]=True

except Exception as e:
    result.update(success=False,error=str(e) if isinstance(e,RuntimeError) else type(e).__name__)
finally:
    if started: run(['stop','--time','15',name])
with (base/'result.json').open('x') as f: json.dump(result,f,indent=2); f.write('\n')
print(json.dumps(result))
raise SystemExit(0 if result.get('success') else 1)
