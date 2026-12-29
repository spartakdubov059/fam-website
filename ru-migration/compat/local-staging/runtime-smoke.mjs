// Exercises the deployed runtime wiring against disposable loopback services only.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {generateKeyPairSync,randomUUID,sign,createHash} from 'node:crypto';
import {mkdtemp,mkdir,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn, spawnSync, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {S3Client, HeadObjectCommand, GetObjectCommand, PutObjectCommand} from '@aws-sdk/client-s3';
import {Driver} from '@ydbjs/core';
import {query,identifier,fragment,join} from '@ydbjs/query';
import sharp from 'sharp';
import {createRuntime,createSchemaReadinessProbe} from '../../app/backend/runtime.mjs';
import {createYdbSchemaHealthCheck} from '../../app/backend/services/ydb-schema-health.mjs';
import {exerciseStageBrowser} from './stage-browser-smoke.mjs';
import {createStageSyntheticAuth} from '../../app/backend/auth/stage-synthetic-auth.mjs';
import {createDatabaseActorResolver} from '../../app/backend/auth/database-actor.mjs';
import {createYdbCredentials} from '../../app/backend/auth/ydb-credentials.mjs';
import {createServer as createAppServer,createRequestHandler} from '../../app/backend/server.mjs';
import {verifyStagingMarker,verifyStageSyntheticProfiles} from '../../app/backend/staging-server.mjs';
import {seedSyntheticStage} from '../../app/backend/synthetic-stage-seed.mjs';
import {runSchoolJob} from '../../app/backend/run-school-job.mjs';
import {auditPrivateMedia} from '../../app/backend/media/media-integrity-audit.mjs';
import {createS3PendingImageStore} from '../../app/backend/media/s3-pending-store.mjs';
import {createFilesystemPrivateStore} from '../../app/backend/media/filesystem-private-store.mjs';
import {createPendingImageStore} from '../../app/backend/media/pending-images.mjs';
import {verifyStagingInstance,ydbPort} from './staging-config.mjs';

await verifyStagingInstance();
const listen=server=>new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port));
});
const close=server=>new Promise(resolve=>server.close(resolve));
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...pair.publicKey.export({format:'jwk'}),kid:'synthetic',alg:'RS256',use:'sig'};
const objects=new Map();
let bucketChecks=0,bucketAvailable=true;
const fixture=createServer(async(req,res)=>{
  try{
    if(req.url==='/keys'&&req.method==='GET'){
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({keys:[jwk]}));return;
    }
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(req.method==='HEAD'&&/^\/synthetic-private\/?$/.test(pathname)&&req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){
      bucketChecks++;res.writeHead(bucketAvailable?200:403);res.end();return;
    }
    if(!pathname.startsWith('/synthetic-private/')||!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){
      res.writeHead(403);res.end();return;
    }
    const key=decodeURIComponent(pathname);
    if(req.method==='PUT'){
      if(req.headers['x-amz-server-side-encryption']!=='AES256'||req.headers['content-type']!=='image/webp'){
        res.writeHead(400);res.end();return;
      }
      if(req.headers['if-none-match']==='*'&&objects.has(key)){res.writeHead(412);res.end();return;}
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const bytes=Buffer.concat(chunks);objects.set(key,bytes);
      res.writeHead(200,{etag:'"'+createHash('md5').update(bytes).digest('hex')+'"'});res.end();return;
    }
    if(req.method==='GET'&&objects.has(key)){
      const bytes=objects.get(key);res.writeHead(200,{'content-type':'image/webp','content-length':bytes.length});res.end(bytes);return;
    }
    if(req.method==='DELETE'){
      objects.delete(key);res.writeHead(204);res.end();return;
    }
    res.writeHead(404);res.end();
  }catch{res.writeHead(500);res.end();}
});
const issuer=await listen(fixture);
const realS3=process.env.FAM_RU_SYNTHETIC_S3_ENDPOINT;
if(realS3 && realS3!=='http://127.0.0.1:19000')throw Error('Only disposable loopback S3 is allowed');
const s3=realS3?new S3Client({endpoint:realS3,region:'us-east-1',forcePathStyle:true,
  credentials:{accessKeyId:'synthetic-test-user',secretAccessKey:'synthetic-test-password'}}):null;
const dir=await mkdtemp(path.join(tmpdir(),'famru-runtime-smoke-'));
const endpoint='grpc://127.0.0.1:'+ydbPort+'/local';
const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
let runtime,app,container,fileContainer;
try{
  await driver.ready();
  const sql=query(driver);
  // Exercise the staging identity guard against the disposable YDB instance.
  const stageMarker=randomUUID().replaceAll('-','');
  await assert.rejects(verifyStagingMarker(sql,stageMarker),/MISMATCH/);
  await sql`INSERT INTO fam_schools (id,name,city) VALUES (${'synthetic-stage-'+stageMarker},'Синтетический стенд','Казань');`;
  await verifyStagingMarker(sql,stageMarker);
  const stageSchool='synthetic-stage-'+stageMarker;
  const seedObjects=new Map();
  const images=createPendingImageStore({sharp,bucket:'synthetic-local',putObject:async input=>{
    const old=seedObjects.get(input.Key);
    if(old) assert.deepEqual(old,input.Body);
    else seedObjects.set(input.Key,Buffer.from(input.Body));
    return {created:!old};
  }});
  await assert.rejects(seedSyntheticStage({sql,images,sharp,marker:stageMarker}),/NOT_SEALED/);
  await sql`INSERT INTO fam_school_bootstrap_seals (school_id,sealed_at) VALUES (${stageSchool},CurrentUtcTimestamp());`;
  const seeded=await seedSyntheticStage({sql,images,sharp,marker:stageMarker});
  assert.equal(seeded.photoListings,3);
  assert.equal(seedObjects.size,3);
  await verifyStageSyntheticProfiles(sql,stageMarker);
  assert.deepEqual(await seedSyntheticStage({sql,images,sharp,marker:stageMarker}),seeded);
  const listings=await sql`SELECT id, status, photo_status FROM fam_listings WHERE school_id = ${stageSchool};`;
  assert.equal(listings[0].length,4);
  assert.ok(listings[0].every(row=>row.status==='active'));


  const school='runtime-synthetic-'+randomUUID(),student=randomUUID(),admin=randomUUID();
  await sql`INSERT INTO fam_schools (id,name,city) VALUES (${school},'Тестовая школа','Казань');`;
  await sql`INSERT INTO fam_school_bootstrap_seals (school_id,sealed_at) VALUES (${school},CurrentUtcTimestamp());`;
  for(const [id,subject,role] of [[student,'student','student'],[admin,'admin','school_admin']]){
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city)
      VALUES (${issuer},${subject},${id},${school},${role},true,'Тест','Пользователь','8А','Казань');`;
  }
  const tokenFile=path.join(dir,'iam-token');
  await writeFile(tokenFile,'synthetic-local-token-only',{mode:0o600});
  const credentialDriver=new Driver(endpoint,{credentialsProvider:createYdbCredentials({FAM_RU_YDB_IAM_TOKEN_FILE:tokenFile}),
    'ydb.sdk.enable_discovery':false});
  try {
    await credentialDriver.ready();
    const actor=await createDatabaseActorResolver(query(credentialDriver))({issuer,subject:'student'});
    assert.equal(actor?.id,student,'runtime credentials must read the synthetic profile');
  } finally { await credentialDriver.close(); }
  const runtimeEnv={
    FAM_RU_DATABASE_URL:endpoint,FAM_RU_YDB_IAM_TOKEN_FILE:tokenFile,FAM_RU_YDB_LOCAL_NO_DISCOVERY:'1',
    FAM_RU_AUTH_ISSUER:issuer,FAM_RU_AUTH_AUDIENCE:'synthetic-app',FAM_RU_AUTH_JWKS_URL:issuer+'/keys',
    FAM_RU_S3_ENDPOINT:realS3||issuer,FAM_RU_S3_BUCKET:realS3?'synthetic-local':'synthetic-private',
    FAM_RU_S3_ACCESS_KEY_ID:realS3?'synthetic-test-user':'synthetic',
    FAM_RU_S3_SECRET_ACCESS_KEY:realS3?'synthetic-test-password':'synthetic-only',
    FAM_RU_S3_REGION:realS3?'us-east-1':'ru-central1',
    FAM_RU_SAFETY_HMAC_KEY:'synthetic-only-'.repeat(4),
  };
  // Read-only school job against the disposable YDB and synthetic configuration.
  assert.deepEqual(await runSchoolJob('runtime_health', {
    env:{ ...runtimeEnv, FAM_RU_SCHOOL_JOBS_ENABLED:'1' }
  }), { ok:true, job:'runtime_health' });
  // GitHub-hosted Ubuntu runners include Chrome. Keep the reviewed workflow
  // unchanged and require the browser check in CI rather than silently skipping.
  if(process.env.GITHUB_ACTIONS==='true'){
    process.env.FAM_RU_CHROMIUM ||= '/usr/bin/google-chrome';
    process.env.FAM_RU_CHROMIUM_NO_SANDBOX='1';
  }
  if(process.env.FAM_RU_CHROMIUM){
    // Put the generated fixture images into the same private S3 used by the app.
    const mediaClient=new S3Client({endpoint:runtimeEnv.FAM_RU_S3_ENDPOINT,region:runtimeEnv.FAM_RU_S3_REGION,
      forcePathStyle:true,credentials:{accessKeyId:runtimeEnv.FAM_RU_S3_ACCESS_KEY_ID,
        secretAccessKey:runtimeEnv.FAM_RU_S3_SECRET_ACCESS_KEY}});
    try {
      for(const [key,bytes] of seedObjects) await mediaClient.send(new PutObjectCommand({
        Bucket:runtimeEnv.FAM_RU_S3_BUCKET,Key:key,Body:bytes,ContentType:'image/webp',ServerSideEncryption:'AES256'}));
    } finally {mediaClient.destroy();}
    await exerciseStageBrowser({runtimeEnv,marker:stageMarker});
    bucketChecks=0;
  }
  // The actual runtime must resolve signed staging roles through the seeded YDB.
  const stageAuth=createStageSyntheticAuth({marker:stageMarker,secret:'s'.repeat(43)});
  await assert.rejects(createRuntime(runtimeEnv,{stageAuthenticate:stageAuth.authenticate}),/STAGE_AUTH_NOT_ALLOWED/);
  const stageRuntime=await createRuntime({...runtimeEnv,FAM_RU_STAGE_ONLY:'1',FAM_RU_STAGE_SYNTHETIC_LOGIN:'1'},
    {stageAuthenticate:stageAuth.authenticate});
  const stageApp=createAppServer(stageRuntime);
  try {
    const stageOrigin=await listen(stageApp);
    for(const [label,role] of [['student','student'],['admin','school_admin'],['council','council_member']]){
      const cookie=stageAuth.issue(label).split(';')[0];
      const response=await fetch(stageOrigin+'/api/v1/me',{headers:{cookie}});
      assert.equal(response.status,200,'Synthetic staging identity must resolve: '+label);
      const result=await response.json();
      assert.equal(result.profile.role,role);
      assert.equal(result.profile.school_id,stageSchool);
    }
    const invalid=await fetch(stageOrigin+'/api/v1/me',{headers:{cookie:stageAuth.issue('admin').split(';')[0]+'x'}});
    assert.equal(invalid.status,401);
  } finally {await close(stageApp);await stageRuntime.close();}
  let origin;
  const runtimeImage=process.env.FAM_RU_TEST_IMAGE || (process.env.GITHUB_ACTIONS==='true'?'famru-ci-runtime:validation':'');
  if(runtimeImage){
    // Linux CI only. Host networking connects the packaged server to the
    // disposable loopback YDB and OIDC/S3 fixture, without publishing a port.
    assert.equal(process.platform,'linux');
    assert.match(runtimeImage,/^famru-ci-runtime:[a-z0-9-]+$/);
    if(!process.env.FAM_RU_TEST_IMAGE){
      const build=spawnSync('docker',['build','--platform','linux/amd64','-t',runtimeImage,
        '-f','ru-migration/deploy/cloud-ru/Containerfile','ru-migration'],{stdio:'inherit'});
      assert.equal(build.status,0,'Packaged runtime image build failed');
    }
    const reservation=createServer();
    origin=await listen(reservation);
    await close(reservation);
    const port=new URL(origin).port;
    const name='famru-ci-runtime-'+randomUUID();
    const vars={...runtimeEnv,FAM_RU_YDB_IAM_TOKEN_FILE:'/run/famru-test-token',FAM_RU_HOST:'127.0.0.1',PORT:port};
    const args=['run','--rm','--name',name,'--network','host','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--user',String(process.getuid())+':'+String(process.getgid()),
      '--mount','type=bind,src='+tokenFile+',dst=/run/famru-test-token,readonly'];
    for(const [key,value] of Object.entries(vars))args.push('-e',key+'='+value);
    args.push(runtimeImage);
    const child=spawn('docker',args,{stdio:['ignore','pipe','pipe']});
    container={name,child};
    let output='';
    child.stdout.on('data',chunk=>{output=(output+chunk).slice(-6000)});
    child.stderr.on('data',chunk=>{output=(output+chunk).slice(-6000)});
    let ready=false;
    for(let i=0;i<120;i++){
      if(child.exitCode!==null)break;
      try{if((await fetch(origin+'/api/health')).status===200){ready=true;break;}}catch{}
      await delay(1000);
    }
    assert.ok(ready,'Packaged runtime did not become ready: '+output);
  }else{
    runtime=await createRuntime(runtimeEnv);
    assert.ok(runtime);
    app=createAppServer(runtime);
    origin=await listen(app);
  }
  const jwt=(subject,key=pair.privateKey)=>{
    const now=Math.floor(Date.now()/1000);
    const enc=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const data=enc({alg:'RS256',kid:'synthetic'})+'.'+enc({iss:issuer,aud:'synthetic-app',sub:subject,iat:now,exp:now+300});
    return data+'.'+sign('RSA-SHA256',Buffer.from(data),key).toString('base64url');
  };
  const request=async(url,{subject,method='GET',body,type,token}={})=>{
    const headers={};
    if(subject||token)headers.authorization='Bearer '+(token||jwt(subject));
    if(body!==undefined)headers['content-type']=type||'application/json';
    const response=await fetch(origin+url,{method,headers,body:body===undefined?undefined:type?body:JSON.stringify(body)});
    const bytes=Buffer.from(await response.arrayBuffer());
    let json;try{json=JSON.parse(bytes.toString());}catch{}
    return {status:response.status,bytes,json};
  };
  const healthy=await request('/api/health');
  assert.equal(healthy.status,200);
  assert.equal(healthy.json.services.schema,true);
  const missingSchema=createYdbSchemaHealthCheck(sql,{identifier,fragment,join,tables:['fam_synthetic_missing_schema_probe']});
  assert.equal(await createSchemaReadinessProbe(missingSchema)(),false);
  assert.equal(bucketChecks,realS3?0:1,'readiness must check the configured bucket');
  assert.equal((await request('/api/health')).status,200);
  assert.equal(bucketChecks,realS3?0:1,'readiness must cache the bucket check');
  assert.equal((await request('/api/v1/me')).status,401);
  assert.equal((await request('/api/v1/me',{token:jwt('student',generateKeyPairSync('rsa',{modulusLength:2048}).privateKey)})).status,401);
  const seededActor=await createDatabaseActorResolver(sql)({issuer,subject:'student'});
  assert.equal(seededActor?.id,student,'synthetic profile must be readable through the actor resolver');
  const profileResponse=await request('/api/v1/me',{subject:'student'});
  assert.equal(profileResponse.status,200,JSON.stringify(profileResponse.json));
  const image=await sharp({create:{width:8,height:8,channels:3,background:'#88aaff'}}).png().toBuffer();
  const initialObjectCount=objects.size;
  const upload=await request('/api/v1/media/pending',{subject:'student',method:'POST',body:image,type:'image/png'});
  assert.equal(upload.status,201,JSON.stringify(upload.json));
  assert.ok(upload.json.image?.key);
  if(s3){
    const input={Bucket:'synthetic-local',Key:upload.json.image.key};
    const metadata=await s3.send(new HeadObjectCommand(input));
    assert.equal(metadata.ServerSideEncryption,'AES256');
    const stored=await s3.send(new GetObjectCommand(input));
    const bytes=Buffer.from(await stored.Body.transformToByteArray());
    assert.equal(bytes.toString('ascii',8,12),'WEBP');
    assert.equal((await fetch(realS3+'/synthetic-local/'+input.Key)).status,403);
  }else assert.equal(objects.size,initialObjectCount+1,'S3 adapter must write through HTTP');
  const listing=await request('/api/v1/listings',{subject:'student',method:'POST',body:{
    title:'Тестовый учебник',description:'Синтетическое объявление для стенда',category:'Учёба',image_key:upload.json.image.key}});
  assert.equal(listing.status,201,JSON.stringify(listing.json));
  // The disposable fixture has no concurrent writers during this audit.
  const auditStore=createS3PendingImageStore(runtimeEnv);
  try {
    const audit=await auditPrivateMedia({sql,store:auditStore,writersStopped:true});
    assert.equal(audit.ok,true,JSON.stringify(audit));
    assert.ok(audit.referenced_objects>=1);
  } finally { auditStore.close(); }

  const photoPath='/api/v1/listings/'+listing.json.id+'/photo';
  assert.equal((await request(photoPath)).status,401);
  assert.equal((await request(photoPath,{subject:'student'})).status,403);
  const photoReview=await request(photoPath,{subject:'admin',method:'PATCH',body:{decision:'approve'}});
  assert.equal(photoReview.status,200,JSON.stringify(photoReview.json));
  const review='/api/v1/listings/'+listing.json.id+'/moderation';
  assert.equal((await request(review,{subject:'student',method:'PATCH',body:{decision:'approve'}})).status,403);
  const approved=await request(review,{subject:'admin',method:'PATCH',body:{decision:'approve'}});
  assert.equal(approved.status,200,JSON.stringify(approved.json));
  const photo=await request(photoPath,{subject:'student'});
  assert.equal(photo.status,200);assert.equal(photo.bytes.toString('ascii',8,12),'WEBP');
  // Exercise the school-host filesystem adapter with the real disposable YDB
  // and application routes. No school server or external storage is contacted.
  const mediaDirectory=path.join(dir,'school-private-media');
  await mkdir(mediaDirectory,{mode:0o700});
  const mediaRoot=await realpath(mediaDirectory);
  const fileEnv=Object.fromEntries(Object.entries(runtimeEnv).filter(([key])=>!key.startsWith('FAM_RU_S3_')));
  Object.assign(fileEnv,{FAM_RU_MEDIA_STORAGE:'filesystem',FAM_RU_MEDIA_ROOT:mediaRoot});
  let fileRuntime,fileApp,fileOrigin;
  const fileStore=createFilesystemPrivateStore(mediaRoot);
  try {
    if(runtimeImage){
      const reservation=createServer();
      fileOrigin=await listen(reservation);
      await close(reservation);
      const name='famru-ci-school-'+randomUUID();
      const vars={...fileEnv,FAM_RU_YDB_IAM_TOKEN_FILE:'/run/famru-test-token',
        FAM_RU_MEDIA_ROOT:'/var/lib/volna-private-media',FAM_RU_HOST:'127.0.0.1',PORT:new URL(fileOrigin).port};
      const args=['run','--rm','--name',name,'--network','host','--read-only','--tmpfs','/tmp:size=64m',
        '--cap-drop=ALL','--security-opt=no-new-privileges','--user',String(process.getuid())+':'+String(process.getgid()),
        '--mount','type=bind,src='+tokenFile+',dst=/run/famru-test-token,readonly',
        '--mount','type=bind,src='+mediaRoot+',dst=/var/lib/volna-private-media'];
      for(const [key,value] of Object.entries(vars))args.push('-e',key+'='+value);
      args.push(runtimeImage);
      const child=spawn('docker',args,{stdio:['ignore','pipe','pipe']});
      fileContainer={name,child};
      let output='';
      child.stdout.on('data',chunk=>{output=(output+chunk).slice(-6000)});
      child.stderr.on('data',chunk=>{output=(output+chunk).slice(-6000)});
      let ready=false;
      for(let i=0;i<120;i++){
        if(child.exitCode!==null)break;
        try{if((await fetch(fileOrigin+'/api/health')).status===200){ready=true;break;}}catch{}
        await delay(1000);
      }
      assert.ok(ready,'School container did not become ready: '+output);
    }else{
      fileRuntime=await createRuntime(fileEnv);
      assert.ok(fileRuntime);
      fileApp=createAppServer(fileRuntime);
      fileOrigin=await listen(fileApp);
    }
    const fileRequest=async(route,{subject,method='GET',body,type}={})=>{
      const headers={authorization:'Bearer '+jwt(subject)};
      if(body!==undefined)headers['content-type']=type||'application/json';
      const response=await fetch(fileOrigin+route,{method,headers,body:body===undefined?undefined:type?body:JSON.stringify(body)});
      const bytes=Buffer.from(await response.arrayBuffer());
      let json;try{json=JSON.parse(bytes.toString());}catch{}
      return {status:response.status,bytes,json};
    };
    const fileHealth=await fileRequest('/api/health',{subject:'student'});
    assert.equal(fileHealth.status,200);
    const fileUpload=await fileRequest('/api/v1/media/pending',{subject:'student',method:'POST',body:image,type:'image/png'});
    assert.equal(fileUpload.status,201,JSON.stringify(fileUpload.json));
    const fileListing=await fileRequest('/api/v1/listings',{subject:'student',method:'POST',body:{
      title:'Школьный стенд',description:'Синтетическое объявление',category:'Учёба',image_key:fileUpload.json.image.key}});
    assert.equal(fileListing.status,201,JSON.stringify(fileListing.json));
    const filePhoto='/api/v1/listings/'+fileListing.json.id+'/photo';
    assert.equal((await fileRequest(filePhoto,{subject:'student'})).status,403);
    assert.equal((await fileRequest(filePhoto,{subject:'admin',method:'PATCH',body:{decision:'approve'}})).status,200);
    assert.equal((await fileRequest('/api/v1/listings/'+fileListing.json.id+'/moderation',{
      subject:'admin',method:'PATCH',body:{decision:'approve'}})).status,200);
    const delivered=await fileRequest(filePhoto,{subject:'student'});
    assert.equal(delivered.status,200);assert.equal(delivered.bytes.toString('ascii',8,12),'WEBP');
    // The audit covers all uploads in this database; the earlier S3 objects
    // belong to a different store, so verify this file independently here.
    const stored=await fileStore.get(fileUpload.json.image.key);
    assert.deepEqual(stored,delivered.bytes);
  } finally {
    fileStore.close();
    if(fileApp?.listening)await close(fileApp);
    await fileRuntime?.close();
    if(fileContainer){
      await promisify(execFile)('docker',['stop','--time','15',fileContainer.name]).catch(()=>{});
      if(fileContainer.child.exitCode===null)fileContainer.child.kill();
      fileContainer=null;
    }
  }
  // Exercise the real Yandex OAuth handler and session against a local provider
  // simulation. The injected transport never makes an external request.
  const yandexUser=randomUUID(),secondUser=randomUUID(),subject='987654321',adminSubject='987654322',secondSubject='987654323';
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city)
    VALUES ('https://login.yandex.ru',${subject},${yandexUser},${school},'student',true,'Тест','Вход','8А','Казань');`;
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city)
    VALUES ('https://login.yandex.ru',${adminSubject},${randomUUID()},${school},'school_admin',true,'Тест','Модератор','8А','Казань');`;
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city)
    VALUES ('https://login.yandex.ru',${secondSubject},${secondUser},${school},'student',true,'Тест','Получатель','8А','Казань');`;
  let handler,yRuntime;
  const yApp=createServer((req,res)=>handler(req,res));
  const yOrigin=await listen(yApp);
  try{
    let challenge,exchanges=0,deliveredCode;
    const newSubject='987654324';
    const authFetch=async(url,options)=>{
      if(String(url)==='https://oauth.yandex.ru/token'){
        exchanges++;
        assert.equal(options.redirect,'error');
        const form=options.body;
        const code=form.get('code');
        assert.ok(['synthetic-code','synthetic-admin-code','synthetic-second-code','synthetic-new-code'].includes(code));
        assert.equal(form.get('redirect_uri'),yOrigin+'/auth/yandex/callback');
        assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),challenge);
        const tokens={'synthetic-code':'synthetic-access-token','synthetic-admin-code':'synthetic-admin-token',
          'synthetic-second-code':'synthetic-second-token','synthetic-new-code':'synthetic-new-token'};
        return {ok:true,json:async()=>({token_type:'bearer',access_token:tokens[code]})};
      }
      if(String(url)==='https://login.yandex.ru/info?format=json'){
        const subjects={'OAuth synthetic-access-token':subject,'OAuth synthetic-admin-token':adminSubject,
          'OAuth synthetic-second-token':secondSubject,'OAuth synthetic-new-token':newSubject};
        assert.ok(Object.hasOwn(subjects,options.headers.authorization));
        return {ok:true,json:async()=>({id:subjects[options.headers.authorization],client_id:'synthetic-client',
          ...(options.headers.authorization==='OAuth synthetic-new-token'?{default_email:'new@example.invalid'}:{})})};
      }
      throw Error('unexpected provider endpoint');
    };
    yRuntime=await createRuntime({
      FAM_RU_DATABASE_URL:endpoint,FAM_RU_YDB_IAM_TOKEN_FILE:tokenFile,FAM_RU_YDB_LOCAL_NO_DISCOVERY:'1',
      FAM_RU_YANDEX_CLIENT_ID:'synthetic-client',FAM_RU_YANDEX_REDIRECT_URI:yOrigin+'/auth/yandex/callback',
      FAM_RU_SESSION_SECRET:'synthetic-session-secret-'.repeat(3),
      FAM_RU_POSTBOX_FROM_EMAIL:'noreply@example.invalid',FAM_RU_POSTBOX_IAM_TOKEN_FILE:tokenFile,
      FAM_RU_S3_ENDPOINT:issuer,FAM_RU_S3_BUCKET:'synthetic-private',
      FAM_RU_S3_ACCESS_KEY_ID:'synthetic',FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-only',
    },{authFetch,postboxFetch:async(url,options)=>{
      assert.equal(url,'https://postbox.cloud.yandex.net/v2/email/outbound-emails');
      assert.equal(options.headers['x-yacloud-subjecttoken'],'synthetic-local-token-only');
      const mail=JSON.parse(options.body);
      assert.deepEqual(mail.Destination.ToAddresses,['new@example.invalid']);
      deliveredCode=/Код подтверждения: (\d{6})/.exec(mail.Content.Simple.Body.Text.Data)?.[1];
      assert.ok(deliveredCode);
      return {ok:true};
    }});
    handler=createRequestHandler(yRuntime);
    bucketAvailable=false;
    const degraded=await fetch(yOrigin+'/api/health');
    assert.equal(degraded.status,503);
    const degradedServices=(await degraded.json()).services;
    assert.equal(degradedServices.objectStorage,false);
    assert.equal(degradedServices.emailVerification,true);
    bucketAvailable=true;
    const start=await fetch(yOrigin+'/auth/yandex/start',{redirect:'manual'});
    assert.equal(start.status,302);
    const authorization=new URL(start.headers.get('location'));
    challenge=authorization.searchParams.get('code_challenge');
    assert.equal(authorization.searchParams.get('code_challenge_method'),'S256');
    const state=authorization.searchParams.get('state');
    const stateCookie=start.headers.get('set-cookie').split(';',1)[0];
    const callback=async returnedState=>fetch(yOrigin+'/auth/yandex/callback?'+new URLSearchParams({
      state:returnedState,code:'synthetic-code'
    }),{headers:{cookie:stateCookie},redirect:'manual'});
    const denied=await callback('incorrect');
    assert.match(denied.headers.get('location'),/auth_error/);
    assert.equal(exchanges,0);
    const loggedIn=await callback(state);
    assert.equal(loggedIn.status,303);
    assert.equal(loggedIn.headers.get('location'),'/');
    assert.equal(exchanges,1);
    const session=loggedIn.headers.getSetCookie().find(value=>value.startsWith('fam_ru_session='));
    assert.ok(session?.includes('HttpOnly'));
    assert.ok(!session.includes('synthetic-access-token'));
    const cookie=session.split(';',1)[0];
    const me=await fetch(yOrigin+'/api/v1/me',{headers:{cookie}});
    assert.equal(me.status,200);
    // Both roles use independently issued Yandex sessions through the actual
    // runtime. Verify a private upload and review across those sessions.
    const adminStart=await fetch(yOrigin+'/auth/yandex/start',{redirect:'manual'});
    const adminAuth=new URL(adminStart.headers.get('location'));
    challenge=adminAuth.searchParams.get('code_challenge');
    const adminLogin=await fetch(yOrigin+'/auth/yandex/callback?'+new URLSearchParams({
      state:adminAuth.searchParams.get('state'),code:'synthetic-admin-code'
    }),{headers:{cookie:adminStart.headers.get('set-cookie').split(';',1)[0]},redirect:'manual'});
    assert.equal(adminLogin.status,303);
    const adminCookie=adminLogin.headers.getSetCookie().find(value=>value.startsWith('fam_ru_session='))?.split(';',1)[0];
    assert.ok(adminCookie&&adminCookie!==cookie);
    const secondStart=await fetch(yOrigin+'/auth/yandex/start',{redirect:'manual'});
    const secondAuth=new URL(secondStart.headers.get('location'));
    challenge=secondAuth.searchParams.get('code_challenge');
    const secondLogin=await fetch(yOrigin+'/auth/yandex/callback?'+new URLSearchParams({
      state:secondAuth.searchParams.get('state'),code:'synthetic-second-code'
    }),{headers:{cookie:secondStart.headers.get('set-cookie').split(';',1)[0]},redirect:'manual'});
    assert.equal(secondLogin.status,303);
    const secondCookie=secondLogin.headers.getSetCookie().find(value=>value.startsWith('fam_ru_session='))?.split(';',1)[0];
    assert.ok(secondCookie&&secondCookie!==cookie&&secondCookie!==adminCookie);
    const yRequest=async(url,{session=cookie,method='GET',body,type}={})=>{
      const headers={cookie:session,origin:yOrigin};
      if(body!==undefined)headers['content-type']=type||'application/json';
      const response=await fetch(yOrigin+url,{method,headers,body:body===undefined?undefined:type?body:JSON.stringify(body)});
      const bytes=Buffer.from(await response.arrayBuffer());let json;try{json=JSON.parse(bytes.toString());}catch{}
      return {status:response.status,bytes,json};
    };
    // A genuinely new OAuth identity gets no school privileges until an
    // independent administrator approves its verified profile request.
    const newStart=await fetch(yOrigin+'/auth/yandex/start',{redirect:'manual'});
    const newAuth=new URL(newStart.headers.get('location'));
    challenge=newAuth.searchParams.get('code_challenge');
    const newLogin=await fetch(yOrigin+'/auth/yandex/callback?'+new URLSearchParams({
      state:newAuth.searchParams.get('state'),code:'synthetic-new-code'
    }),{headers:{cookie:newStart.headers.get('set-cookie').split(';',1)[0]},redirect:'manual'});
    const newCookie=newLogin.headers.getSetCookie().find(value=>value.startsWith('fam_ru_session='))?.split(';',1)[0];
    assert.ok(newCookie);
    const newcomer=(url,options={})=>yRequest(url,{...options,session:newCookie});
    const profileApplication={school_id:school,first_name:'Тест',last_name:'Новичок',class_name:'8А',role:'school_admin'};
    assert.equal((await newcomer('/api/v1/profile-requests',{method:'POST',body:profileApplication})).status,403);
    const verification='/api/v1/profile-requests/email-verification';
    const sent=await newcomer(verification,{method:'POST',body:{action:'send'}});
    assert.equal(sent.status,202,JSON.stringify(sent.json));
    assert.ok(deliveredCode);
    assert.equal((await newcomer(verification,{method:'POST',body:{action:'verify',code:deliveredCode}})).status,200);
    const submitted=await newcomer('/api/v1/profile-requests',{method:'POST',body:profileApplication});
    assert.equal(submitted.status,202,JSON.stringify(submitted.json));
    assert.equal((await newcomer('/api/v1/profile-requests/'+submitted.json.request_id,{
      method:'PATCH',body:{decision:'approve'}})).status,403);
    const approvedProfile=await yRequest('/api/v1/profile-requests/'+submitted.json.request_id,{
      session:adminCookie,method:'PATCH',body:{decision:'approve'}});
    assert.equal(approvedProfile.status,200,JSON.stringify(approvedProfile.json));
    const newProfile=await newcomer('/api/v1/me');
    assert.equal(newProfile.status,200);
    assert.equal(newProfile.json.profile.role,'student');
    assert.equal(newProfile.json.profile.school_id,school);
    assert.equal((await newcomer('/api/v1/profile-requests',{method:'POST',body:profileApplication})).status,409);
    // Editing a profile must preserve the account and its privileges, and reject
    // stale edits from another session instead of silently overwriting them.
    const original=await yRequest('/api/v1/me',{session:secondCookie});
    assert.equal(original.status,200);
    const originalProfile=original.json.profile;
    const edit={first_name:'Тест',last_name:'Обновлённый',class_name:'8А',person_type:'student',
      expected_revision:originalProfile.profile_revision,role:'school_admin'};
    const updated=await yRequest('/api/v1/me',{session:secondCookie,method:'PATCH',body:edit});
    assert.equal(updated.status,200,JSON.stringify(updated.json));
    assert.equal(updated.json.profile.id,secondUser);
    assert.equal(updated.json.profile.role,'student');
    assert.equal(updated.json.profile.last_name,'Обновлённый');
    assert.notEqual(updated.json.profile.profile_revision,originalProfile.profile_revision);
    const stale=await yRequest('/api/v1/me',{session:secondCookie,method:'PATCH',body:edit});
    assert.equal(stale.status,409,JSON.stringify(stale.json));
    assert.equal((await yRequest('/api/v1/me',{session:secondCookie})).json.profile.last_name,'Обновлённый');
    const staffEdit=await yRequest('/api/v1/me',{session:secondCookie,method:'PATCH',body:{
      expected_revision:updated.json.profile.profile_revision,first_name:'Тест',last_name:'Обновлённый',
      class_name:'',person_type:'school_staff',staff_position:'Библиотекарь',role:'school_admin'}});
    assert.equal(staffEdit.status,200,JSON.stringify(staffEdit.json));
    assert.equal(staffEdit.json.profile.role,'student');
    assert.equal(staffEdit.json.profile.staff_verification_status,'pending');
    assert.equal((await yRequest('/api/v1/staff-verifications',{session:secondCookie})).status,403);
    const staffQueue=await yRequest('/api/v1/staff-verifications',{session:adminCookie});
    assert.ok(staffQueue.json.requests.some(row=>row.user_id===secondUser));
    const staffReview=await yRequest('/api/v1/staff-verifications/'+secondUser,{
      session:adminCookie,method:'PATCH',body:{decision:'approved'}});
    assert.equal(staffReview.status,200,JSON.stringify(staffReview.json));
    assert.equal((await yRequest('/api/v1/me',{session:secondCookie})).json.profile.staff_verification_status,'approved');
    const yUpload=await yRequest('/api/v1/media/pending',{method:'POST',body:image,type:'image/png'});
    assert.equal(yUpload.status,201,JSON.stringify(yUpload.json));
    const yListing=await yRequest('/api/v1/listings',{method:'POST',body:{title:'Тестовый обмен',
      description:'Синтетическое объявление для проверки входа',category:'Учёба',image_key:yUpload.json.image.key}});
    assert.equal(yListing.status,201,JSON.stringify(yListing.json));
    const yPhoto='/api/v1/listings/'+yListing.json.id+'/photo';
    const yReview='/api/v1/listings/'+yListing.json.id+'/moderation';
    assert.equal((await yRequest(yPhoto)).status,403);
    assert.equal((await yRequest(yReview,{method:'PATCH',body:{decision:'approve'}})).status,403);
    assert.equal((await yRequest(yPhoto,{session:adminCookie,method:'PATCH',body:{decision:'approve'}})).status,200);
    assert.equal((await yRequest(yReview,{session:adminCookie,method:'PATCH',body:{decision:'approve'}})).status,200);
    const visible=await yRequest(yPhoto);
    assert.equal(visible.status,200);assert.equal(visible.bytes.toString('ascii',8,12),'WEBP');
    const ideaUpload=await yRequest('/api/v1/ideas/media/pending',{method:'POST',body:image,type:'image/png'});
    assert.equal(ideaUpload.status,201,JSON.stringify(ideaUpload.json));
    const idea=await yRequest('/api/v1/ideas',{method:'POST',body:{
      text:'Предлагаю школьный обмен настольными играми',image_keys:[ideaUpload.json.image.key]}});
    assert.equal(idea.status,201,JSON.stringify(idea.json));
    const ideaPhoto='/api/v1/ideas/'+idea.json.id+'/images/0';
    assert.equal((await yRequest(ideaPhoto,{session:secondCookie})).status,404);
    assert.equal((await yRequest(ideaPhoto,{session:adminCookie})).status,200);
    const ideaReview='/api/v1/school/ideas/'+idea.json.id;
    assert.equal((await yRequest(ideaReview+'/images',{session:secondCookie,method:'PATCH',body:{decision:'approve'}})).status,403);
    assert.equal((await yRequest(ideaReview+'/moderation',{session:adminCookie,method:'PATCH',body:{decision:'approve'}})).status,200);
    assert.equal((await yRequest(ideaReview+'/images',{session:adminCookie,method:'PATCH',body:{decision:'approve'}})).status,200);
    assert.equal((await yRequest(ideaPhoto,{session:secondCookie})).status,404);
    assert.equal((await yRequest(ideaPhoto)).status,200);
    const workflow='/api/v1/school/ideas/workflow/'+idea.json.id+'/status';
    const transition=status=>yRequest(workflow,{session:adminCookie,method:'PATCH',body:{status}});
    assert.equal((await transition('done')).status,404);
    assert.equal((await transition('in_progress')).status,200);
    assert.equal((await transition('done')).status,200);
    const ownIdeas=await yRequest('/api/v1/me/ideas');
    assert.ok(ownIdeas.json.ideas.some(item=>item.id===idea.json.id&&item.admin_status==='done'));
    // Event capacity and private applicant lists must hold through the deployed
    // runtime, including cancellation and an organizer-reviewed application.
    const makeEvent=async(type,capacity)=>yRequest('/api/v1/listings',{session:adminCookie,method:'POST',body:{
      title:'Встреча в библиотеке',description:'Обсудим прочитанные книги',category:'Мероприятия',
      event_type:type,max_seats:capacity,event_date:'2099-12-01',event_time:'15:00'}});
    const event=await makeEvent('limited',1);
    assert.equal(event.status,201,JSON.stringify(event.json));
    const approveEvent=id=>yRequest('/api/v1/listings/'+id+'/moderation',
      {session:adminCookie,method:'PATCH',body:{decision:'approve'}});
    assert.equal((await approveEvent(event.json.id)).status,200);
    const registrations='/api/v1/listings/'+event.json.id+'/registrations';
    const register=session=>yRequest(registrations,{session,method:'POST'});
    assert.equal((await register(cookie)).status,201);
    assert.equal((await register(secondCookie)).status,409);
    const ownRegistrations=await yRequest('/api/v1/event-registrations');
    assert.ok(ownRegistrations.json.registrations.some(row=>row.event_id===event.json.id));
    const applicants=await yRequest(registrations,{session:adminCookie});
    assert.ok(applicants.json.applicants.some(row=>row.user_id===yandexUser));
    assert.deepEqual((await yRequest(registrations,{session:secondCookie})).json.applicants,[]);
    assert.equal((await yRequest(registrations+'/me',{method:'DELETE'})).status,200);
    assert.equal((await register(secondCookie)).status,201);
    const requested=await makeEvent('request',0);
    assert.equal(requested.status,201,JSON.stringify(requested.json));
    assert.equal((await approveEvent(requested.json.id)).status,200);
    const requestPath='/api/v1/listings/'+requested.json.id+'/registrations';
    const application=await yRequest(requestPath,{method:'POST'});
    assert.equal(application.status,201,JSON.stringify(application.json));
    assert.equal(application.json.registration.status,'pending');
    const reviewApplication=requestPath+'/'+yandexUser;
    assert.equal((await yRequest(reviewApplication,{session:secondCookie,method:'PATCH',body:{decision:'approve'}})).status,404);
    assert.equal((await yRequest(reviewApplication,{session:adminCookie,method:'PATCH',body:{decision:'approve'}})).status,200);
    const readKeys=['school-listing:'+yListing.json.id,'release:synthetic'];
    assert.equal((await yRequest('/api/v1/notification-reads',{session:secondCookie,method:'POST',
      body:{expected_account_id:secondUser,notification_keys:readKeys}})).status,200);
    const readState=await yRequest('/api/v1/notification-reads',{session:secondCookie});
    assert.deepEqual(new Set(readState.json.notification_keys),new Set(readKeys));
    assert.deepEqual((await yRequest('/api/v1/notification-reads')).json.notification_keys,[]);
    const favorite=await yRequest('/api/v1/listings/'+yListing.json.id+'/favorite',{session:secondCookie,method:'PUT'});
    assert.equal(favorite.status,200,JSON.stringify(favorite.json));
    const favorites=await yRequest('/api/v1/favorites',{session:secondCookie});
    assert.ok(favorites.json.favorite_ids.includes(yListing.json.id));
    const message=await yRequest('/api/v1/messages',{method:'POST',body:{receiver_id:secondUser,body:'Здравствуйте, объявление ещё актуально?'}});
    assert.equal(message.status,201,JSON.stringify(message.json));
    if(message.json.status==='pending'){
      assert.equal((await yRequest('/api/v1/messages/moderation',{session:secondCookie})).status,403);
      const approval=await yRequest('/api/v1/messages/moderation/'+message.json.id,{session:adminCookie,method:'PATCH',body:{decision:'approve'}});
      assert.equal(approval.status,200,JSON.stringify(approval.json));
    }else assert.equal(message.json.status,'approved');
    const inbox=await yRequest('/api/v1/messages',{session:secondCookie});
    assert.ok(inbox.json.messages.some(item=>item.id===message.json.id));
    const notices=await yRequest('/api/v1/notifications/messages',{session:secondCookie});
    assert.ok(notices.json.messages.some(item=>item.id===message.json.id));
    assert.ok(!(await yRequest('/api/v1/messages',{session:adminCookie})).json.messages.some(item=>item.id===message.json.id));
    const sentNotices=await yRequest('/api/v1/notifications/messages');
    assert.ok(!sentNotices.json.messages.some(item=>item.id===message.json.id));
    // Verify deletion through the deployed YDB and signed S3 adapters, after
    // all scenarios that need the listing have completed.
    const ownListing='/api/v1/listings/'+yListing.json.id;
    assert.equal((await yRequest(ownListing,{session:secondCookie,method:'DELETE'})).status,404);
    const removed=await yRequest(ownListing,{method:'DELETE'});
    assert.equal(removed.status,200,JSON.stringify(removed.json));
    assert.equal(removed.json.image_cleanup,'complete');
    assert.ok(!(await yRequest('/api/v1/favorites',{session:secondCookie})).json.favorite_ids.includes(yListing.json.id));
    assert.equal((await yRequest(yPhoto)).status,404);
    assert.equal([...objects.keys()].some(key=>key.endsWith('/'+yUpload.json.image.key)),false,
      'the signed S3 delete must remove the listing image');
    const secondLogout=await fetch(yOrigin+'/auth/yandex/logout',{method:'POST',headers:{cookie:secondCookie,origin:yOrigin}});
    assert.equal(secondLogout.status,204);
    const adminLogout=await fetch(yOrigin+'/auth/yandex/logout',{method:'POST',headers:{cookie:adminCookie,origin:yOrigin}});
    assert.equal(adminLogout.status,204);
    assert.equal((await yRequest('/api/v1/me',{session:adminCookie})).status,401);
    const invalidLogout=await fetch(yOrigin+'/auth/yandex/logout',{method:'POST',headers:{cookie,origin:'https://invalid.example'}});
    assert.equal(invalidLogout.status,403);
    const logout=await fetch(yOrigin+'/auth/yandex/logout',{method:'POST',headers:{cookie,origin:yOrigin}});
    assert.equal(logout.status,204);
  }finally{
    await close(yApp);
    await yRuntime?.close();
  }
  console.log('PRODUCTION_RUNTIME_SMOKE_PASS: YDB, signed OIDC, simulated Yandex OAuth PKCE, S3 HTTP, moderation and private media');
}finally{
  if(fileContainer){
    await promisify(execFile)('docker',['stop','--time','15',fileContainer.name]).catch(()=>{});
    if(fileContainer.child.exitCode===null)fileContainer.child.kill();
  }
  if(container){
    await promisify(execFile)('docker',['stop','--time','15',container.name]).catch(()=>{});
    if(container.child.exitCode===null)container.child.kill();
  }
  if(app?.listening)await close(app);
  await runtime?.close();
  s3?.destroy();
  await driver.close();
  await close(fixture);
  await rm(dir,{recursive:true,force:true});
}
