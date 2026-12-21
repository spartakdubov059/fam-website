// Exercises the deployed runtime wiring against disposable loopback services only.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {generateKeyPairSync,randomUUID,sign,createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Driver} from '@ydbjs/core';
import {query,identifier,fragment,join} from '@ydbjs/query';
import sharp from 'sharp';
import {createRuntime,createSchemaReadinessProbe} from '../../app/backend/runtime.mjs';
import {createYdbSchemaHealthCheck} from '../../app/backend/services/ydb-schema-health.mjs';
import {createDatabaseActorResolver} from '../../app/backend/auth/database-actor.mjs';
import {createYdbCredentials} from '../../app/backend/auth/ydb-credentials.mjs';
import {createServer as createAppServer,createRequestHandler} from '../../app/backend/server.mjs';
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
    res.writeHead(404);res.end();
  }catch{res.writeHead(500);res.end();}
});
const issuer=await listen(fixture);
const dir=await mkdtemp(path.join(tmpdir(),'famru-runtime-smoke-'));
const endpoint='grpc://127.0.0.1:'+ydbPort+'/local';
const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
let runtime,app;
try{
  await driver.ready();
  const sql=query(driver);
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
  runtime=await createRuntime({
    FAM_RU_DATABASE_URL:endpoint,FAM_RU_YDB_IAM_TOKEN_FILE:tokenFile,FAM_RU_YDB_LOCAL_NO_DISCOVERY:'1',
    FAM_RU_AUTH_ISSUER:issuer,FAM_RU_AUTH_AUDIENCE:'synthetic-app',FAM_RU_AUTH_JWKS_URL:issuer+'/keys',
    FAM_RU_S3_ENDPOINT:issuer,FAM_RU_S3_BUCKET:'synthetic-private',
    FAM_RU_S3_ACCESS_KEY_ID:'synthetic',FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-only',
    FAM_RU_SAFETY_HMAC_KEY:'synthetic-only-'.repeat(4),
  });
  assert.ok(runtime);
  app=createAppServer(runtime);
  const origin=await listen(app);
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
  assert.equal(bucketChecks,1,'readiness must check the actual bucket');
  assert.equal((await request('/api/health')).status,200);
  assert.equal(bucketChecks,1,'readiness must cache the bucket check');
  assert.equal((await request('/api/v1/me')).status,401);
  assert.equal((await request('/api/v1/me',{token:jwt('student',generateKeyPairSync('rsa',{modulusLength:2048}).privateKey)})).status,401);
  const seededActor=await createDatabaseActorResolver(sql)({issuer,subject:'student'});
  assert.equal(seededActor?.id,student,'synthetic profile must be readable through the actor resolver');
  const profileResponse=await request('/api/v1/me',{subject:'student'});
  assert.equal(profileResponse.status,200,JSON.stringify(profileResponse.json));
  const image=await sharp({create:{width:8,height:8,channels:3,background:'#88aaff'}}).png().toBuffer();
  const upload=await request('/api/v1/media/pending',{subject:'student',method:'POST',body:image,type:'image/png'});
  assert.equal(upload.status,201,JSON.stringify(upload.json));
  assert.equal(objects.size,1,'real S3 adapter must write through HTTP');
  assert.ok(upload.json.image?.key);
  const listing=await request('/api/v1/listings',{subject:'student',method:'POST',body:{
    title:'Тестовый учебник',description:'Синтетическое объявление для стенда',category:'Учёба',image_key:upload.json.image.key}});
  assert.equal(listing.status,201,JSON.stringify(listing.json));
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
  // Exercise the real Yandex OAuth handler and session against a local provider
  // simulation. The injected transport never makes an external request.
  const yandexUser=randomUUID(),subject='987654321';
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city)
    VALUES ('https://login.yandex.ru',${subject},${yandexUser},${school},'student',true,'Тест','Вход','8А','Казань');`;
  let handler,yRuntime;
  const yApp=createServer((req,res)=>handler(req,res));
  const yOrigin=await listen(yApp);
  try{
    let challenge,exchanges=0;
    const authFetch=async(url,options)=>{
      if(String(url)==='https://oauth.yandex.ru/token'){
        exchanges++;
        assert.equal(options.redirect,'error');
        const form=options.body;
        assert.equal(form.get('code'),'synthetic-code');
        assert.equal(form.get('redirect_uri'),yOrigin+'/auth/yandex/callback');
        assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),challenge);
        return {ok:true,json:async()=>({token_type:'bearer',access_token:'synthetic-access-token'})};
      }
      if(String(url)==='https://login.yandex.ru/info?format=json'){
        assert.equal(options.headers.authorization,'OAuth synthetic-access-token');
        return {ok:true,json:async()=>({id:subject,client_id:'synthetic-client'})};
      }
      throw Error('unexpected provider endpoint');
    };
    yRuntime=await createRuntime({
      FAM_RU_DATABASE_URL:endpoint,FAM_RU_YDB_IAM_TOKEN_FILE:tokenFile,FAM_RU_YDB_LOCAL_NO_DISCOVERY:'1',
      FAM_RU_YANDEX_CLIENT_ID:'synthetic-client',FAM_RU_YANDEX_REDIRECT_URI:yOrigin+'/auth/yandex/callback',
      FAM_RU_SESSION_SECRET:'synthetic-session-secret-'.repeat(3),
      FAM_RU_S3_ENDPOINT:issuer,FAM_RU_S3_BUCKET:'synthetic-private',
      FAM_RU_S3_ACCESS_KEY_ID:'synthetic',FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-only',
    },{authFetch});
    handler=createRequestHandler(yRuntime);
    bucketAvailable=false;
    const degraded=await fetch(yOrigin+'/api/health');
    assert.equal(degraded.status,503);
    assert.equal((await degraded.json()).services.objectStorage,false);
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
  if(app?.listening)await close(app);
  await runtime?.close();
  await driver.close();
  await close(fixture);
  await rm(dir,{recursive:true,force:true});
}
