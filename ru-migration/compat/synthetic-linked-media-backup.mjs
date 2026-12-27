import {createHash,timingSafeEqual} from 'node:crypto';
import {decodeSyntheticLinkedBackup} from './synthetic-linked-rehearsal.mjs';
import {prepareProfileAvatarYdbImportPlan} from './profile-avatar-ydb-import.mjs';
import {prepareAvatarReviewImportPlan} from './avatar-review-ydb-import.mjs';
import {prepareLinkedLegacyEvents} from './linked-legacy-events.mjs';

const MAX_OBJECT=2*1024*1024,MAX_TOTAL=8*1024*1024,MAX_ARCHIVE=12*1024*1024;
const keyPattern=/^pending\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/i;
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>({ok:false,code,live_cutover_authorized:false});
export const validLinkedMediaBytes=(bytes,ref)=>Buffer.isBuffer(bytes)&&bytes.length===ref.size&&bytes.length<=MAX_OBJECT
  &&bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'
  &&hash(bytes)===ref.sha256;
const validBytes=validLinkedMediaBytes;

// The linked record backup and both avatar manifests must be independently
// verified first. Only private, owner-scoped target keys are accepted.
export function syntheticLinkedMediaManifest({recordBytes,recordSha256,profileExport,avatarQueue,recordMaxBytes}={},{chunked=false}={}){
  const linked=decodeSyntheticLinkedBackup(recordBytes,recordSha256,{maxBytes:recordMaxBytes});
  const profile=prepareProfileAvatarYdbImportPlan(profileExport);
  const emptyQueue=linked.ok&&linked.plans[21]?.code==='AVATAR_QUEUE_LINKED_PLAN'
    &&linked.plans[21].exported?.code==='AVATAR_QUEUE_EMPTY_REVIEWED'
    &&linked.plans[21].exported.disposition==='no_rows_verified'
    &&hex(linked.plans[21].exported.source_digest)
    &&typeof linked.plans[21].exported.reviewed_by==='string'
    &&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(linked.plans[21].exported.reviewed_by)
    &&Array.isArray(linked.plans[21].rows)&&linked.plans[21].rows.length===0&&avatarQueue==null;
  const queue=emptyQueue?{ok:true,integrityById:new Map()}:prepareAvatarReviewImportPlan(avatarQueue);
  if(!linked.ok||!profile.ok||!queue.ok)return fail('INVALID_LINKED_MEDIA_INPUT');
  try{
    const refs=[],seen=new Set();let total=0;
    const add=(key,sha256,size,userId)=>{
      if(typeof key!=='string'||!keyPattern.test(key)||!key.toLowerCase().startsWith('pending/'+String(userId).toLowerCase()+'/')
          ||!hex(sha256)||!Number.isSafeInteger(size)||size<12||size>MAX_OBJECT||seen.has(key))
        throw Error('invalid media reference');
      seen.add(key);total+=size;
      if(total>(chunked?MAX_OBJECT*10000:MAX_TOTAL)||seen.size>(chunked?10000:1000))throw Error('media limit');
      refs.push({key,sha256,size});
    };
    const listing=linked.plans[0],ideas=linked.plans[6];
    // Historical events become hidden listings, but their media is kept in
    // a separate plan. Include it in the same backup as ordinary listings.
    const eventPlan=linked.plans[23];
    if(eventPlan){
      const events=prepareLinkedLegacyEvents(eventPlan,listing.listings);
      if(!events.ok)throw Error('event relation');
      for(const row of events.listings.listing_media??[]){
        const owner=events.listings.listings.find(item=>item.id===row.listing_id);
        if(!owner||owner.user_id!==row.user_id||owner.image_key!==row.image_key)throw Error('event media relation');
        add(row.image_key,row.target_sha256,row.byte_length,row.user_id);
      }
    }
    for(const row of listing.listing_media??[]){
      const owner=listing.listings.find(item=>item.id===row.listing_id);
      if(!owner||owner.user_id!==row.user_id||owner.image_key!==row.image_key)throw Error('listing relation');
      add(row.image_key,row.target_sha256,row.byte_length,row.user_id);
    }
    for(const row of ideas.media.image_integrity??[]){
      const image=ideas.media.idea_images.find(item=>item.idea_id===row.idea_id&&item.image_index===row.image_index);
      if(!image||image.object_key!==row.object_key)throw Error('idea relation');
      add(row.object_key,row.target_sha256,row.byte_length,image.user_id);
    }
    for(const row of profile.rows)add(row.image_key,row.target_sha256,row.target_byte_length,row.user_id);
    for(const row of queue.integrityById.values())add(row.image_key,row.target_sha256,row.byte_length,row.user_id);
    refs.sort((a,b)=>a.key.localeCompare(b.key));
    return {ok:true,refs,record_digest:linked.manifest_digest,
      manifest_digest:hash(JSON.stringify([linked.manifest_digest,refs])),live_cutover_authorized:false};
  }catch{return fail('INVALID_LINKED_MEDIA_MANIFEST');}
}

// No storage credentials or network clients are created here. The caller
// supplies a disposable synthetic store. A digest must be kept separately.
export async function backupSyntheticLinkedMedia(input,{readObject}={}){
  const manifest=syntheticLinkedMediaManifest(input);
  if(!manifest.ok||typeof readObject!=='function')return fail('INVALID_LINKED_MEDIA_INPUT');
  try{
    const objects=[];
    for(const ref of manifest.refs){
      const bytes=await readObject(ref.key);
      if(!validBytes(bytes,ref))return fail('LINKED_MEDIA_OBJECT_MISMATCH');
      objects.push({...ref,base64:bytes.toString('base64')});
    }
    const bytes=Buffer.from(JSON.stringify({version:1,manifest_digest:manifest.manifest_digest,objects}));
    if(bytes.length>MAX_ARCHIVE)return fail('LINKED_MEDIA_BACKUP_TOO_LARGE');
    return {ok:true,bytes,sha256:hash(bytes),live_cutover_authorized:false};
  }catch{return fail('LINKED_MEDIA_READ_FAILED');}
}

export function decodeSyntheticLinkedMedia(bytes,expectedSha256,input){
  const manifest=syntheticLinkedMediaManifest(input);
  if(!manifest.ok||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_ARCHIVE||!hex(expectedSha256))
    return fail('INVALID_LINKED_MEDIA_BACKUP_INPUT');
  if(!timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(expectedSha256,'hex')))return fail('LINKED_MEDIA_BACKUP_DIGEST_MISMATCH');
  try{
    const archive=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!archive||Object.keys(archive).length!==3||archive.version!==1||archive.manifest_digest!==manifest.manifest_digest
        ||!Array.isArray(archive.objects)||archive.objects.length!==manifest.refs.length)return fail('LINKED_MEDIA_BACKUP_MANIFEST_MISMATCH');
    const objects=[];
    for(let i=0;i<manifest.refs.length;i++){
      const ref=manifest.refs[i],item=archive.objects[i];
      if(!item||Object.keys(item).length!==4||item.key!==ref.key||item.sha256!==ref.sha256||item.size!==ref.size
          ||typeof item.base64!=='string'||item.base64.length>4*Math.ceil(ref.size/3))return fail('LINKED_MEDIA_BACKUP_MANIFEST_MISMATCH');
      const data=Buffer.from(item.base64,'base64');
      if(data.toString('base64')!==item.base64||!validBytes(data,ref))return fail('LINKED_MEDIA_OBJECT_MISMATCH');
      objects.push({...ref,bytes:data});
    }
    return {ok:true,objects,live_cutover_authorized:false};
  }catch{return fail('INVALID_LINKED_MEDIA_BACKUP_FORMAT');}
}

// Bind storage access to the already verified manifest. The caller must supply
// an isolated store. This adapter does not discover credentials or endpoints.
export function createSyntheticLinkedMediaAccess(input,store,options){
  const manifest=syntheticLinkedMediaManifest(input,options);
  if(!manifest.ok||typeof store?.get!=='function'||typeof store?.putVerifiedPrivateImage!=='function')
    throw new TypeError('verified linked manifest and isolated private store required');
  const refs=new Map(manifest.refs.map(ref=>[ref.key,ref]));
  const requireRef=key=>{const ref=refs.get(key);if(!ref)throw new TypeError('unknown linked media key');return ref;};
  return Object.freeze({
    async readObject(key){
      requireRef(key);
      try{return await store.get(key);}
      catch(error){
        if(error?.$metadata?.httpStatusCode===404||['NoSuchKey','NotFound'].includes(error?.name))return null;
        throw error;
      }
    },
    async putIfAbsent(key,bytes){
      const ref=requireRef(key);
      if(!validBytes(bytes,ref))throw new TypeError('invalid linked media bytes');
      return store.putVerifiedPrivateImage({key,bytes,sha256:ref.sha256});
    },
  });
}

// Never overwrite an existing object. Check every existing object before
// writing, then verify every conditional write by reading it back. A failed
// restore may have created objects; it is safe to retry with the same archive.
export async function restoreSyntheticLinkedMedia(bytes,sha256,input,{readObject,putIfAbsent}={}){
  const decoded=decodeSyntheticLinkedMedia(bytes,sha256,input);
  if(!decoded.ok||typeof readObject!=='function'||typeof putIfAbsent!=='function')return fail('INVALID_LINKED_MEDIA_RESTORE_INPUT');
  let created=0;
  try{
    for(const item of decoded.objects){
      const existing=await readObject(item.key);
      if(existing!==null&&!validBytes(existing,item))return fail('LINKED_MEDIA_RESTORE_CONFLICT');
    }
    for(const item of decoded.objects){
      const existing=await readObject(item.key);
      if(existing===null){
        const result=await putIfAbsent(item.key,Buffer.from(item.bytes));
        if(result===true)created++;
      }else if(!validBytes(existing,item))throw Error('conflict');
      if(!validBytes(await readObject(item.key),item))throw Error('readback');
    }
    return {ok:true,created,verified:decoded.objects.length,live_cutover_authorized:false};
  }catch{return {...fail('LINKED_MEDIA_RESTORE_FAILED'),created};}
}
