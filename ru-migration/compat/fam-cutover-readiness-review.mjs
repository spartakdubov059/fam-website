import { createPublicKey } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateFamCutoverReadiness } from './fam-cutover-readiness.mjs';

const roles=new Set(['technical_reviewer','security_reviewer','operations_reviewer','identity_reviewer',
  'infra_reviewer','release_owner','legal_reviewer','operator_approver','school_approver']);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{3,100}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)
  &&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));

export function parseTrustedSigners(input){
  if(!exact(input,['version','signers'])||input.version!==1||!Array.isArray(input.signers)
    ||!input.signers.length||input.signers.length>100)throw new Error('invalid_trust_store');
  const result=new Map(), keyOwners=new Map();
  for(const s of input.signers){
    if(!exact(s,['signer_id','principal_id','roles','public_key'])||!id(s.signer_id)||!id(s.principal_id)
      ||result.has(s.signer_id)||!Array.isArray(s.roles)||!s.roles.length||new Set(s.roles).size!==s.roles.length
      ||s.roles.some(r=>!roles.has(r))||typeof s.public_key!=='string'||s.public_key.length>1024
      ||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(s.public_key))
      throw new Error('invalid_trust_store');
    const publicKey=createPublicKey(s.public_key);
    if(publicKey.asymmetricKeyType!=='ed25519')throw new Error('invalid_trust_store');
    const fingerprint=publicKey.export({type:'spki',format:'der'}).toString('base64');
    if(keyOwners.has(fingerprint)&&keyOwners.get(fingerprint)!==s.principal_id)throw new Error('invalid_trust_store');
    keyOwners.set(fingerprint,s.principal_id);
    result.set(s.signer_id,{publicKey,principal_id:s.principal_id,roles:[...s.roles]});
  }
  return result;
}

export async function loadCutoverVerification(trust,attestations,readArtifact){
  const trustedSigners=parseTrustedSigners(trust);
  if(!Array.isArray(attestations)||!attestations.length||attestations.length>100||typeof readArtifact!=='function')
    throw new Error('invalid_attestations');
  const artifacts=new Map();let total=0;
  for(const a of attestations){
    if(!a||!digest(a.artifact_sha256))throw new Error('invalid_attestations');
    if(artifacts.has(a.artifact_sha256))continue;
    const bytes=await readArtifact(a.artifact_sha256);
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>32*1024*1024)throw new Error('invalid_artifact');
    total+=bytes.length;
    if(total>64*1024*1024)throw new Error('artifact_limit');
    artifacts.set(a.artifact_sha256,bytes);
  }
  return {trustedSigners,artifacts,attestations};
}

async function directory(path){
  const absolute=resolve(path);
  if(await realpath(absolute)!==absolute||!(await lstat(absolute)).isDirectory())throw new Error('invalid_directory');
  return absolute;
}
function contains(parent,child){
  const rel=relative(parent,child);
  return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel));
}
async function readBounded(path,limit){
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size<1||stat.size>limit)throw new Error('invalid_file');
    const buffer=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset!==stat.size)throw new Error('invalid_file');
    return buffer.subarray(0,offset);
  }finally{await handle.close();}
}
async function json(path){return JSON.parse((await readBounded(path,1024*1024)).toString('utf8'));}

// The operator must provision the trust directory independently of the evidence.
// This command only reads files and never performs a cutover.
export async function reviewCutoverDirectories(trustPath,evidencePath){
  const trust=await directory(trustPath), evidence=await directory(evidencePath);
  if(contains(trust,evidence)||contains(evidence,trust))throw new Error('trust_must_be_separate');
  const artifactDir=await directory(resolve(evidence,'artifacts'));
  const verification=await loadCutoverVerification(await json(resolve(trust,'signers.json')),
    await json(resolve(evidence,'attestations.json')),hash=>readBounded(resolve(artifactDir,hash),32*1024*1024));
  return evaluateFamCutoverReadiness(await json(resolve(evidence,'manifest.json')),{verification});
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.length!==4||args[0]!=='--trust-dir'||args[2]!=='--evidence-dir'){
    console.error('Usage: node fam-cutover-readiness-review.mjs --trust-dir PATH --evidence-dir PATH');
    process.exitCode=2;
  }else{
    try{
      const result=await reviewCutoverDirectories(args[1],args[3]);
      console.log(JSON.stringify(result,null,2));
      if(!result.ok)process.exitCode=1;
    }catch{
      console.error(JSON.stringify({ok:false,live_cutover_authorized:false,code:'INVALID_OR_UNAVAILABLE_EVIDENCE'}));
      process.exitCode=1;
    }
  }
}
