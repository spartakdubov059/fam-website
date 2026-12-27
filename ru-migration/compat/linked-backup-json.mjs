import { createHash } from 'node:crypto';

// Keep the v1 JSON bytes stable while avoiding a single stringify of all plans.
// Plans are plain JSON data prepared by the synthetic import mappers.
function* arrayItems(values) {
  yield '[';
  for (let i=0;i<values.length;i++) {
    if (i) yield ',';
    yield JSON.stringify(values[i]) ?? 'null';
  }
  yield ']';
}

export function linkedPlanDigest(names,plans) {
  const digest=createHash('sha256');
  digest.update('["fam-ru-linked-rehearsal-v1",');
  digest.update(JSON.stringify(names));
  digest.update(',');
  for (const part of arrayItems(plans)) digest.update(part,'utf8');
  return digest.update(']').digest('hex');
}

export function encodeLinkedBackup(plans,manifestDigest,maxBytes) {
  const chunks=[],digest=createHash('sha256');
  let size=0;
  function append(text) {
    const bytes=Buffer.from(text,'utf8');
    size+=bytes.length;
    if(size>maxBytes) return false;
    chunks.push(bytes);
    digest.update(bytes);
    return true;
  }
  if(!append('{"version":1,"manifest_digest":'+JSON.stringify(manifestDigest)+',"plans":')) return null;
  for(const part of arrayItems(plans)) if(!append(part)) return null;
  if(!append('}')) return null;
  return {bytes:Buffer.concat(chunks,size),sha256:digest.digest('hex')};
}
