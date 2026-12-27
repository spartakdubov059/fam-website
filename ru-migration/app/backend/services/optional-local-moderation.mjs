// The advisor is optional. Its absence never grants publication rights.
export async function initializeOptionalLocalModeration({ enabled = false,
  load = () => import('../../../moderation-lab/local-advisor.mjs') } = {}) {
  if (!enabled) return { advisor: null, status: 'disabled' };
  try {
    const module = await load();
    const advisor = await module.createLocalModerationAdvisor();
    if (typeof advisor?.advise !== 'function') throw new Error('invalid_advisor');
    return { advisor, status: 'available' };
  } catch {
    // Keep the site and manual review available. Do not expose model errors or content.
    return { advisor: null, status: 'unavailable_manual_review' };
  }
}

// Bound the HTTP wait without releasing the model's own concurrency guard.
// Inference may continue in the background until the local model returns.
export async function requestModerationAdvice(advisor, text, timeoutMs = 10000) {
  if (typeof advisor?.advise !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
    throw new Error('advice_unavailable');
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => advisor.advise(text)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('advice_timeout')), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
