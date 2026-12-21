import { parseTrustedReviewIds } from './services/ru-pr-review-evidence.mjs';
import { createRuPrCheckVerifier } from './services/ru-pr-check-evidence.mjs';

try {
  const [number, sha, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('invalid_arguments');
  const verify = createRuPrCheckVerifier({ token: process.env.FAM_RU_GITHUB_READ_TOKEN,
    reviewerIds: parseTrustedReviewIds(process.env.FAM_RU_GITHUB_REVIEWER_IDS),
    ownerIds: parseTrustedReviewIds(process.env.FAM_RU_GITHUB_OWNER_IDS) });
  const result = await verify({ number: Number(number), sha });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 2;
} catch {
  console.error('Проверка GitHub недоступна или аргументы неверны.');
  process.exitCode = 2;
}
