// Read an authenticated request incrementally. Content-Length is advisory.
export async function readBoundedRequest(request, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("invalid_body_limit");
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes))
    return { ok: false, code: "request_too_large" };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return { ok: false, code: "request_too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "invalid_request" };
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch { return { ok: false, code: "invalid_encoding" }; }
}
