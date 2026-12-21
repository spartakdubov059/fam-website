import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { MODEL_FILES, MODEL_REVISION } from './model-manifest.mjs';

const labels = new Set(['non-toxic','insult','obscenity','threat','dangerous']);
// Advisory only. No remote model loading, content logging, or publication decisions.
export async function createLocalModerationAdvisor() {
  const root = new URL('./model/', import.meta.url);
  for (const [file, digest] of Object.entries(MODEL_FILES)) {
    const bytes = await readFile(new URL(file, root));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('local_model_digest_mismatch');
  }
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  let classifier;
  try { classifier = await pipeline('text-classification', fileURLToPath(root), { dtype: 'q8', local_files_only: true }); }
  catch { throw new Error('local_model_unavailable'); }
  let busy = false, windowStart = 0, count = 0;
  return Object.freeze({ async advise(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 10000) throw new Error('invalid_advice_input');
    const now = Date.now();
    if (now < windowStart || now - windowStart >= 60000) { windowStart = now; count = 0; }
    if (busy || count >= 10) throw new Error('advice_rate_limited');
    busy = true; count++;
    try {
      const result = await classifier(text, { top_k: null, function_to_apply: 'sigmoid', truncation: true, max_length: 512 });
      if (!Array.isArray(result) || result.length !== labels.size || new Set(result.map(item => item.label)).size !== labels.size
          || result.some(item => !labels.has(item.label) || !Number.isFinite(item.score) || item.score < 0 || item.score > 1)) {
        throw new Error('invalid_model_result');
      }
      return { revision: MODEL_REVISION, scores: Object.fromEntries(result.map(item => [item.label, Number(item.score.toFixed(3))])) };
    } finally { busy = false; }
  } });
}
