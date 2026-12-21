import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MODEL_REVISION as REVISION, MODEL_FILES as FILES } from './model-manifest.mjs';

const BASE = `https://huggingface.co/onnx-community/rubert-tiny-toxicity-ONNX/resolve/${REVISION}/`;

const root = new URL('./model/', import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');

for (const [path, expected] of Object.entries(FILES)) {
  const target = new URL(path, root);
  await mkdir(dirname(target.pathname), { recursive: true });
  try {
    const existing = await readFile(target);
    if (digest(existing) !== expected) throw new Error(`existing model file hash mismatch: ${path}`);
    continue;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const response = await fetch(BASE + path.replace('model_quantized.onnx', 'model_int8.onnx'));
  if (!response.ok) throw new Error(`model download failed (${response.status}): ${path}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== expected) throw new Error(`downloaded model file hash mismatch: ${path}`);
  await writeFile(target, bytes, { flag: 'wx' });
  process.stdout.write(`verified ${path} (${bytes.length} bytes)\n`);
}

process.stdout.write(`Model assets verified at pinned revision ${REVISION}.\n`);
