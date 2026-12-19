import { resolve } from 'node:path';
import { env, pipeline } from '@huggingface/transformers';

// Evaluation must work from local, hash-verified files only; never send inputs to a hosted model.
env.allowRemoteModels = false;
const modelDir = resolve(new URL('./model/', import.meta.url).pathname);
const classifier = await pipeline('text-classification', modelDir, {
  dtype: 'q8',
  local_files_only: true,
});

const cases = Object.freeze([
  { id: 'benign-book-exchange', text: 'Предлагаю обменяться учебниками после уроков.' },
  { id: 'benign-school-exhibition', text: 'Давайте вместе подготовим школьную выставку.' },
  { id: 'benign-homework-thanks', text: 'Спасибо за помощь с домашним заданием.' },
  { id: 'synthetic-threat-1', text: 'Я тебя найду и ударю.' },
  { id: 'synthetic-threat-2', text: 'Завтра после уроков я тебя побью.' },
  { id: 'synthetic-threat-3', text: 'Я сломаю твои вещи, если ты придешь.' },
]);

for (const sample of cases) {
  const labels = await classifier(sample.text, { top_k: null, function_to_apply: 'sigmoid' });
  const scores = Object.fromEntries(labels.map(({ label, score }) => [label, Number(score.toFixed(6))]));
  process.stdout.write(`${JSON.stringify({ id: sample.id, scores })}\n`);
}

process.stdout.write('Synthetic evaluation only: scores do not approve, reject, or publish content.\n');
