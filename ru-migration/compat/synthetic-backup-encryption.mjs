import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

// Synthetic rehearsal only. The caller supplies and retains the key separately.
const magic=Buffer.from('FAMRU-SYN-B1','ascii');
const maxBytes=8*1024*1024;
const ivBytes=12,tagBytes=16;
const failure=code=>({ok:false,code,live_cutover_authorized:false});
const validKey=key=>Buffer.isBuffer(key)&&key.length===32;

export function sealSyntheticBackup(bytes,key){
  if(!validKey(key)||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxBytes)
    return failure('INVALID_SYNTHETIC_ENVELOPE_INPUT');
  const iv=randomBytes(ivBytes);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(magic);
  const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {ok:true,bytes:Buffer.concat([magic,iv,cipher.getAuthTag(),ciphertext]),live_cutover_authorized:false};
}

export function openSyntheticBackup(bytes,key){
  const header=magic.length+ivBytes+tagBytes;
  if(!validKey(key)||!Buffer.isBuffer(bytes)||bytes.length<=header||bytes.length>header+maxBytes
      ||!bytes.subarray(0,magic.length).equals(magic))
    return failure('INVALID_SYNTHETIC_ENVELOPE_INPUT');
  try{
    const iv=bytes.subarray(magic.length,magic.length+ivBytes);
    const tag=bytes.subarray(magic.length+ivBytes,header);
    const decipher=createDecipheriv('aes-256-gcm',key,iv);
    decipher.setAAD(magic);
    decipher.setAuthTag(tag);
    const plaintext=Buffer.concat([decipher.update(bytes.subarray(header)),decipher.final()]);
    return {ok:true,bytes:plaintext,live_cutover_authorized:false};
  }catch{return failure('SYNTHETIC_ENVELOPE_AUTHENTICATION_FAILED');}
}
