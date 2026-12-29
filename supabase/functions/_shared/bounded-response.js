/**
 * Keep the deadline active until the response body has been consumed.
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init]
 * @param {{timeoutMs?: number, maxBytes?: number, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<Response>}
 */
export async function fetchBoundedResponse(input, init = {}, options = {}) {
  const { timeoutMs = 12000, maxBytes = 262144, fetchImpl = fetch } = options;
  const controller = new AbortController();
  const upstreamSignal = init.signal;
  let timer, rejectDeadline, activeReader;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const abort = () => {
    controller.abort();
    if (activeReader) void activeReader.cancel().catch(() => {});
    rejectDeadline(new DOMException("Request aborted", "AbortError"));
  };
  if (upstreamSignal?.aborted) abort();
  else upstreamSignal?.addEventListener("abort", abort, { once: true });
  timer = setTimeout(abort, timeoutMs);
  const read = async () => {
    if (controller.signal.aborted) throw new DOMException("Request aborted", "AbortError");
    const response = await fetchImpl(input, { ...init, signal: controller.signal });
    if (!response.ok) {
      if (response.body) void response.body.cancel().catch(() => {});
      return response;
    }
    if (!response.body) return response;
    const reader = response.body.getReader();
    activeReader = reader;
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw new DOMException("Request aborted", "AbortError");
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new RangeError("Response too large");
        chunks.push(value);
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
      activeReader = null;
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return new Response(body, {
      status: response.status, statusText: response.statusText, headers: response.headers
    });
  };
  try { return await Promise.race([read(), deadline]); }
  finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener("abort", abort);
  }
}
