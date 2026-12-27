import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {createSyntheticSchoolAccountPayloadReader} from './school-accounts-disposition.mjs';
import {createSyntheticRestrictedArchive} from './synthetic-restricted-archive.mjs';
import {archiveSyntheticSchoolAccounts} from './synthetic-school-account-archive.mjs';
import {createPostgresSchoolAccountReader,reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const admin=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,user:'synthetic_school_reader',password:'synthetic-school-only'});
const id=randomUUID(),user=randomUUID(),school=randomUUID();
try{
  await admin.query(`CREATE TABLE public.school_accounts(id uuid PRIMARY KEY,user_id uuid,school_id uuid,
    account_name text,is_verified boolean,created_at timestamptz);
    CREATE ROLE synthetic_school_reader LOGIN PASSWORD 'synthetic-school-only';
    GRANT SELECT ON public.school_accounts TO synthetic_school_reader;`);
  await admin.query('INSERT INTO public.school_accounts VALUES($1,$2,$3,$4,true,$5)',[id,user,school,'synthetic-only','2026-11-24T11:00:00.123456Z']);
  await assert.rejects(reader.query('UPDATE public.school_accounts SET is_verified=false'));
  const snapshotReader=createPostgresSchoolAccountReader(reader);
  const snapshot=await snapshotReader.readSnapshot();
  assert.equal(snapshot.ok,true);
  assert.deepEqual(Object.keys(snapshot.rows[0]),['id','source_sha256']);
  const config={snapshotReader,decisions:[{source_id:id,source_sha256:snapshot.rows[0].source_sha256,
    reviewed_by:randomUUID(),disposition:'exclude',archive_receipt:null}]};
  assert.equal((await reviewSchoolAccountDisposition(config)).ok,true);
  const objects=new Map(),key=randomBytes(32),reviewer=config.decisions[0].reviewed_by;
  const store={async putIfAbsent(id,bytes){if(!objects.has(id))objects.set(id,Buffer.from(bytes));},
    async get(id){return objects.get(id);}};
  const archive=createSyntheticRestrictedArchive({environment:'synthetic',store,key,
    authorizeReview:async x=>x.sourceTable==='public.school_accounts'&&x.sourceId===id&&x.reviewedBy===reviewer});
  const readPayload=createSyntheticSchoolAccountPayloadReader(reader,{environment:'synthetic'});
  const decisions=[{source_id:id,source_sha256:snapshot.rows[0].source_sha256,reviewed_by:reviewer}];
  const options={environment:'synthetic',snapshotReader,readPayload,archive,decisions};
  const archived=await archiveSyntheticSchoolAccounts(options);
  assert.equal(archived.ok,true,JSON.stringify(archived));
  assert.equal(archived.receipts[0].disposition,'restricted_archive');
  const receipt=archived.receipts[0].archive_receipt;
  const restored=await archive.restore({sourceTable:'public.school_accounts',sourceId:id,
    sourceSha256:decisions[0].source_sha256,reviewedBy:reviewer,receipt});
  assert.equal(restored.ok,true);
  assert.equal(createHash('sha256').update(restored.bytes).digest('hex'),decisions[0].source_sha256);
  assert.equal(JSON.parse(restored.bytes.toString())[3],'synthetic-only');
  assert.equal((await archiveSyntheticSchoolAccounts(options)).receipts[0].archive_receipt,receipt);
  assert.equal(objects.size,1);
  assert.equal((await archiveSyntheticSchoolAccounts({...options,decisions:[{...decisions[0],reviewed_by:randomUUID()}]})).ok,false);
  assert.equal(await readPayload({sourceId:id,sourceSha256:'a'.repeat(64)}),null);
  await admin.query('UPDATE public.school_accounts SET is_verified=false WHERE id=$1',[id]);
  assert.equal((await reviewSchoolAccountDisposition(config)).code,'SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  assert.equal((await archiveSyntheticSchoolAccounts(options)).code,'SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  assert.equal(await readPayload({sourceId:id,sourceSha256:decisions[0].source_sha256}),null);

  console.log('POSTGRES_SCHOOL_ACCOUNT_DISPOSITION_PASS: encrypted archive readback, replay and changed source detected');
}finally{await reader.end();await admin.end();}
