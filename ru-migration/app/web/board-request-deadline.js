// An optional board request must not erase a successful independent response.
export async function withBoardDeadline(load, timeoutMs, fallback) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => load(controller.signal)).catch(() => fallback),
      new Promise(resolve => { timer = setTimeout(() => { resolve(fallback); controller.abort(); }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
