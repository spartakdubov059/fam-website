import { createHash, timingSafeEqual } from 'node:crypto';
import { backupSyntheticLinkedMigration,decodeSyntheticLinkedBackup,MAX_SYNTHETIC_RECORD_PARTS_BYTES } from './synthetic-linked-rehearsal.mjs';
import { sealSyntheticBackup,openSyntheticBackup } from './synthetic-backup-encryption.mjs';

const CHUNK=4*1024*1024, MAX=MAX_SYNTHETIC_RECORD_PARTS_BYTES;
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const matches=(b,s)=>Buffer.isBuffer(b)&&hex(s)&&timingSafeEqual(Buffer.from(hash(b),'hex'),Buffer.from(s,'hex'));
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));

// Verify the actual target and checkpoints before writing any encrypted parts.
export async function sealSyntheticRecordParts(options={}, {key,putPartIfAbsent,readPart}={}) {
  if (!Buffer.isBuffer(key)||key.length!==32||[putPartIfAbsent,readPart].some(fn=>typeof fn!=='function'))
    return fail('INVALID_RECORD_PARTS_INPUT');
  const backup=await backupSyntheticLinkedMigration({...options,maxBytes:MAX});
  if(!backup.ok)return backup;
  try {
    const parts=[];
    for(let offset=0;offset<backup.bytes.length;offset+=CHUNK){
      const sealed=sealSyntheticBackup(backup.bytes.subarray(offset,offset+CHUNK),key,'media');
      if(!sealed.ok)return sealed;
      const sha=hash(sealed.bytes);
      await putPartIfAbsent(sha,sealed.bytes);
      if(!matches(await readPart(sha),sha))return fail('RECORD_PART_WRITE_UNVERIFIED');
      parts.push(sha);
    }
    const root=sealSyntheticBackup(Buffer.from(JSON.stringify({version:1,size:backup.bytes.length,
      records_sha256:backup.sha256,parts})),key,'media');
    return root.ok?{...root,sha256:hash(root.bytes),records:{bytes:backup.bytes,sha256:backup.sha256}}:root;
  }catch{return fail('RECORD_PART_BACKUP_INTERRUPTED');}
}

export async function openSyntheticRecordParts({bytes,sha256,key,readPart}={}) {
  if(!Buffer.isBuffer(bytes)||bytes.length>65536||!matches(bytes,sha256)||typeof readPart!=='function')
    return fail('INVALID_RECORD_PARTS_INPUT');
  const opened=openSyntheticBackup(bytes,key,'media');
  if(!opened.ok)return opened;
  try{
    const root=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if(!exact(root,['version','size','records_sha256','parts'])||root.version!==1
      ||!Number.isSafeInteger(root.size)||root.size<1||root.size>MAX||!hex(root.records_sha256)
      ||!Array.isArray(root.parts)||root.parts.length!==Math.ceil(root.size/CHUNK)
      ||root.parts.some(p=>!hex(p))||new Set(root.parts).size!==root.parts.length)
      return fail('INVALID_RECORD_PARTS_ROOT');
    const chunks=[];
    for(let i=0;i<root.parts.length;i++){
      const sealed=await readPart(root.parts[i]);
      if(!Buffer.isBuffer(sealed)||sealed.length>CHUNK+64||!matches(sealed,root.parts[i]))
        return fail('RECORD_PART_MISMATCH');
      const part=openSyntheticBackup(sealed,key,'media');
      if(!part.ok||part.bytes.length!==Math.min(CHUNK,root.size-i*CHUNK))return fail('RECORD_PART_MISMATCH');
      chunks.push(part.bytes);
    }
    const records=Buffer.concat(chunks,root.size);
    const decoded=decodeSyntheticLinkedBackup(records,root.records_sha256,{maxBytes:MAX});
    return decoded.ok?{ok:true,bytes:records,sha256:root.records_sha256,plans:decoded.plans,
      live_cutover_authorized:false}:decoded;
  }catch{return fail('INVALID_RECORD_PARTS_FORMAT');}
}
