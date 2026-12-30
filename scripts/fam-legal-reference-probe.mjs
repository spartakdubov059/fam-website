// Diagnostic only. A reference catalogue cannot prove official publication.
const REFERENCE = "https://pravo.gov.ru/proxy/ips/?fattrib=1&start_search=";
const MAX_BYTES = 65536;

export async function probeLegalReference({ fetchImpl = fetch } = {}) {
  const result = status => ({ source: "official_reference_catalogue", status, publication_verified: false });
  try {
    const response = await fetchImpl(REFERENCE, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      await response.body?.cancel();
      return result("http_" + response.status);
    }
    const contentType = response.headers.get("content-type") || "";
    if (!/text\/html/i.test(contentType) || !response.body) {
      await response.body?.cancel();
      return result("unexpected_format");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (size < MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.subarray(0, MAX_BYTES - size);
        chunks.push(part);
        size += part.length;
      }
    } finally { await reader.cancel(); }
    const bytes = Buffer.concat(chunks.map(part => Buffer.from(part)));
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] || "utf-8";
    const text = new TextDecoder(charset).decode(bytes);
    return result(text.includes("Законодательство России") ? "catalogue_detected" : "unrecognized_content");
  } catch (error) {
    return result(error?.name === "TimeoutError" ? "network_timeout" : "network_error");
  }
}
