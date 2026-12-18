/** Check file signatures before copying staged photos into public storage. */
export function matchesImageSignature(bytes, mime) {
  if (!(bytes instanceof Uint8Array)) return false;
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v);
  if (mime === "image/webp") return bytes.length >= 12
    && String.fromCharCode(...bytes.slice(0,4)) === "RIFF"
    && String.fromCharCode(...bytes.slice(8,12)) === "WEBP";
  return false;
}
