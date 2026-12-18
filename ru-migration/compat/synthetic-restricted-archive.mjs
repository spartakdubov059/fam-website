import {createHash,timingSafeEqual} from 'node:crypto';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';

// Rehearsal only. The caller supplies an isolated store with immutable put
// semantics and keeps the encryption key separately. No cloud client or key
// discovery is provided. Production archival requires a separate approval.
const hash=value=>createHash('sha256').update(value).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tables=new Set(['public.school_accounts','public.profiles','auth.users']);
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const binding=x=>x&&tables.has(x.sourceTable)&&uuid.test(x.sourceId??'')
  &&hex.test(x.sourceSha256??'')&&uuid.test(x.reviewedBy??'');
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const equalHash=(a,b)=>typeof a==='string'&&typeof b==='string'&&hex.test(a)&&hex.test(b)
  &&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const receiptFor=(identity,payloadSha256)=>hash(JSON.stringify(['fam-ru-synthetic-restricted-v1',
  identity.sourceTable,identity.sourceId,identity.sourceSha256,identity.reviewedBy,payloadSha256]));

export function createSyntheticRestrictedArchive({store,key,authorizeReview,environment}={}){
  if(environment!=='synthetic'||!Buffer.isBuffer(key)||key.length!==32
    ||typeof store?.putIfAbsent!=='function'||typeof store?.get!=='function'
    ||typeof authorizeReview!=='function')throw new TypeError('isolated synthetic archive required');
  const secret=Buffer.from(key);
  const objectKey=receipt=>'restricted-synthetic/'+receipt;
  async function authorized(input){
    try{return await authorizeReview(Object.freeze({...input}))===true;}catch{return false;}
  }
  async function readVerified(input){
    if(!binding(input)||!hex.test(input.receipt??'')||!await authorized({
      sourceTable:input.sourceTable,sourceId:input.sourceId,sourceSha256:input.sourceSha256,reviewedBy:input.reviewedBy,
    }))return null;
    try{
      const encrypted=await store.get(objectKey(input.receipt));
      if(!Buffer.isBuffer(encrypted))return null;
      const opened=openSyntheticBackup(encrypted,secret);
      if(!opened.ok)return null;
      const record=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
      if(!exact(record,['version','sourceTable','sourceId','sourceSha256','reviewedBy','payloadSha256','payload'])
        ||record.version!==1||!binding(record)||record.sourceTable!==input.sourceTable||record.sourceId!==input.sourceId
        ||record.sourceSha256!==input.sourceSha256||record.reviewedBy!==input.reviewedBy
        ||typeof record.payload!=='string'||record.payload.length>3*1024*1024)return null;
      const payload=Buffer.from(record.payload,'base64');
      return payload.length>0&&payload.length<=2*1024*1024&&payload.toString('base64')===record.payload
        &&equalHash(hash(payload),record.payloadSha256)&&equalHash(receiptFor(record,record.payloadSha256),input.receipt)?payload:null;
    }catch{return null;}
  }
  const verify=async input=>Buffer.isBuffer(await readVerified(input));
  async function restore(input){
    const bytes=await readVerified(input);
    return bytes?{ok:true,bytes,live_cutover_authorized:false}:fail('SYNTHETIC_ARCHIVE_RESTORE_DENIED');
  }
  async function archive(input){
    if(!binding(input)||!Buffer.isBuffer(input.payload)||!input.payload.length||input.payload.length>2*1024*1024)
      return fail('INVALID_SYNTHETIC_ARCHIVE_INPUT');
    const identity={sourceTable:input.sourceTable,sourceId:input.sourceId,sourceSha256:input.sourceSha256,reviewedBy:input.reviewedBy};
    const payload=Buffer.from(input.payload);
    if(!await authorized(identity))return fail('SYNTHETIC_ARCHIVE_REVIEW_REQUIRED');
    try{
      const payloadSha256=hash(payload),receipt=receiptFor(identity,payloadSha256);
      // The receipt is stable across retries while encryption uses a fresh IV.
      // An existing object is accepted only after authenticated readback.
      const record={version:1,...identity,payloadSha256,payload:payload.toString('base64')};
      const sealed=sealSyntheticBackup(Buffer.from(JSON.stringify(record)),secret);
      if(!sealed.ok)return fail('SYNTHETIC_ARCHIVE_SEAL_FAILED');
      await store.putIfAbsent(objectKey(receipt),sealed.bytes);
      if(!await verify({...identity,receipt}))return fail('SYNTHETIC_ARCHIVE_READBACK_FAILED');
      return {ok:true,code:'SYNTHETIC_ARCHIVE_VERIFIED',receipt,live_cutover_authorized:false};
    }catch{return fail('SYNTHETIC_ARCHIVE_WRITE_FAILED');}
  }
  return Object.freeze({archive,verify,restore});
}
