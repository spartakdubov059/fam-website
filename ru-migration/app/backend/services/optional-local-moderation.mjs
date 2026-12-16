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
