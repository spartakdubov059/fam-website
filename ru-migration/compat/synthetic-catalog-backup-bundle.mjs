import {createHash,timingSafeEqual} from 'node:crypto';
import {backupSyntheticCatalogMigration,restoreSyntheticCatalogBackup} from './synthetic-catalog-rehearsal.mjs';
import {decodeSyntheticLinkedBackup,SYNTHETIC_CATALOG_STEP_COUNT} from './synthetic-linked-rehearsal.mjs';
import {backupSyntheticLinkedMedia,decodeSyntheticLinkedMedia,restoreSyntheticLinkedMedia} from './synthetic-linked-media-backup.mjs';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const mediaInput=(records,plans)=>({recordBytes:records.bytes,recordSha256:records.sha256,
  profileExport:plans[19],avatarQueue:plans[21]?.exported?.mapping});

// The key and returned ciphertext digest must be retained separately. This
// bundles records and object bytes; linked identity proofs remain independent.
export async function sealSyntheticCatalogBundle({sql,runId,plans,mediaStore,key}={}){
  if(!Buffer.isBuffer(key)||key.length!==32||!Array.isArray(plans)||plans.length!==SYNTHETIC_CATALOG_STEP_COUNT
    ||typeof mediaStore?.get!=='function')return fail('INVALID_CATALOG_BUNDLE_INPUT');
  const records=await backupSyntheticCatalogMigration({sql,runId,plans,mediaStore});
  if(!records.ok)return records;
  const media=await backupSyntheticLinkedMedia(mediaInput(records,plans),{readObject:key=>mediaStore.get(key)});
  if(!media.ok)return media;
  const payload=Buffer.from(JSON.stringify({version:1,records:records.bytes.toString('base64'),
    records_sha256:records.sha256,media:media.bytes.toString('base64'),media_sha256:media.sha256}));
  const sealed=sealSyntheticBackup(payload,key,'bundle');
  return sealed.ok?{...sealed,sha256:hash(sealed.bytes)}:sealed;
}

export function decodeSyntheticCatalogBundle({bytes,sha256,key}={}){
  if(!Buffer.isBuffer(bytes)||bytes.length>28*1024*1024+64||!hex(sha256))return fail('INVALID_CATALOG_BUNDLE_INPUT');
  if(!timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(sha256,'hex')))return fail('CATALOG_BUNDLE_DIGEST_MISMATCH');
  const opened=openSyntheticBackup(bytes,key,'bundle');
  if(!opened.ok)return opened;
  try{
    const env=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if(!exact(env,['version','records','records_sha256','media','media_sha256'])||env.version!==1
      ||!hex(env.records_sha256)||!hex(env.media_sha256))return fail('INVALID_CATALOG_BUNDLE_FORMAT');
    const decode=(value,max)=>{
      if(typeof value!=='string'||value.length>4*Math.ceil(max/3))throw Error('invalid size');
      const b=Buffer.from(value,'base64');
      if(!b.length||b.length>max||b.toString('base64')!==value)throw Error('invalid encoding');
      return b;
    };
    const records={bytes:decode(env.records,8*1024*1024),sha256:env.records_sha256};
    const media={bytes:decode(env.media,12*1024*1024),sha256:env.media_sha256};
    const linked=decodeSyntheticLinkedBackup(records.bytes,records.sha256);
    if(!linked.ok||linked.plans.length!==SYNTHETIC_CATALOG_STEP_COUNT)return fail('CATALOG_BUNDLE_RECORDS_INVALID');
    const input=mediaInput(records,linked.plans);
    const decoded=decodeSyntheticLinkedMedia(media.bytes,media.sha256,input);
    if(!decoded.ok)return fail('CATALOG_BUNDLE_MEDIA_INVALID');
    return {ok:true,records,media,mediaInput:input,object_count:decoded.objects.length,live_cutover_authorized:false};
  }catch{return fail('INVALID_CATALOG_BUNDLE_FORMAT');}
}

// Verify the whole bundle before any write. Object writes are conditional and
// resumable. Records are imported only after all objects have been read back.
export async function restoreSyntheticCatalogBundle({bytes,sha256,key,sql,runId,readObject,putIfAbsent,afterImport}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof runId!=='string'
    ||!/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId)||typeof readObject!=='function'||typeof putIfAbsent!=='function')
    return fail('INVALID_CATALOG_BUNDLE_RESTORE');
  const decoded=decodeSyntheticCatalogBundle({bytes,sha256,key});
  if(!decoded.ok)return decoded;
  const media=await restoreSyntheticLinkedMedia(decoded.media.bytes,decoded.media.sha256,decoded.mediaInput,{readObject,putIfAbsent});
  if(!media.ok)return media;
  const records=await restoreSyntheticCatalogBackup({sql,runId,...decoded.records,afterImport,
    mediaStore:{get:readObject}});
  return records.ok?{...records,objects_verified:media.verified,objects_created:media.created}
    :{...records,objects_created:media.created};
}
