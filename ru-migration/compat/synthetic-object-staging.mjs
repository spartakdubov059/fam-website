import {mkdtemp,writeFile,rm,readdir,lstat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const MAX_OBJECT=64*1024,MAX_TOTAL=8*1024*1024,MAX_COUNT=10000;
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));

// Disposable synthetic archive staging only; never accepts real photos or personal data.
// Validate and copy the complete input before asynchronous writes. Only the trusted
// local test writer is injectable; this is not a filesystem sandbox for hostile code.
export async function stageSyntheticObjects(objects,{root=tmpdir(),writeObject=writeFile}={}){
 if(!Array.isArray(objects)||objects.length>MAX_COUNT||typeof writeObject!=='function')throw new TypeError('synthetic objects and writer are required');
 const seen=new Set(),prepared=[];
 let total=0;
 for(const object of objects){
  if(!exact(object,['object_key','bytes'])||typeof object.object_key!=='string'||!/^synthetic-[a-z0-9-]{1,64}$/.test(object.object_key)
    ||seen.has(object.object_key)||!Buffer.isBuffer(object.bytes)||object.bytes.length===0||object.bytes.length>MAX_OBJECT
    ||!/^synthetic:[a-zA-Z0-9 _.-]+$/.test(object.bytes.toString('latin1')))throw Error('INVALID_SYNTHETIC_OBJECT');
  total+=object.bytes.length;
  if(total>MAX_TOTAL)throw Error('SYNTHETIC_OBJECT_TOTAL_TOO_LARGE');
  seen.add(object.object_key);prepared.push({object_key:object.object_key,bytes:Buffer.from(object.bytes)});
 }
 const dir=await mkdtemp(join(root,'fam-ru-disposable-media-'));
 try{
  for(const object of prepared)await writeObject(join(dir,object.object_key),Buffer.from(object.bytes),{mode:0o600,flag:'wx'});
  const entries=await readdir(dir,{withFileTypes:true});
  if(entries.length!==prepared.length||entries.some(e=>!e.isFile()||!seen.has(e.name)))throw Error('SYNTHETIC_STAGING_INVENTORY_MISMATCH');
  for(const object of prepared){
   const path=join(dir,object.object_key),info=await lstat(path);
   if(!info.isFile()||info.nlink!==1||info.size!==object.bytes.length||(info.mode&0o077)!==0)throw Error('SYNTHETIC_STAGING_FILE_MISMATCH');
   // Read a bounded number of bytes, not an arbitrary size supplied by the writer.
   const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==object.bytes.length||stat.ino!==info.ino||stat.dev!==info.dev)throw Error('SYNTHETIC_STAGING_FILE_MISMATCH');
    const actual=Buffer.alloc(object.bytes.length+1);
    let offset=0;
    while(offset<actual.length){
     const result=await handle.read(actual,offset,actual.length-offset,offset);
     if(!result.bytesRead)break;
     offset+=result.bytesRead;
    }
    if(offset!==object.bytes.length||!actual.subarray(0,offset).equals(object.bytes))throw Error('SYNTHETIC_STAGING_BYTES_MISMATCH');
   }finally{await handle.close();}
  }
  return dir;
 }catch(error){
  await rm(dir,{recursive:true,force:true});
  throw error;
 }
}
