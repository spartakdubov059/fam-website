import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const reviewer = readFileSync(new URL("supabase/functions/moderate/dispute-reviewer.ts", root), "utf8");
const moderator = readFileSync(new URL("supabase/functions/moderate/index.ts", root), "utf8");
const contentSafety = readFileSync(new URL("supabase/functions/moderate/content-safety.js", root), "utf8");

test("the idea prompt explicitly permits constructive criticism and frustrated tone", () => {
  assert.match(reviewer, /КОНСТРУКТИВНАЯ КРИТИКА разрешена/);
  assert.match(reviewer, /Обычная грубость, резкая формулировка, непопулярное мнение или критика не являются основанием для manual_review/);
  assert.match(reviewer, /не направляй такую идею на дополнительную проверку только из-за отрицательного тона/i);
});

test("ordinary personal insults, spam and unclear accusations are automatically rejected, not manually queued", () => {
  assert.match(reviewer, /ОТКЛОНЯЙ автоматически/);
  assert.match(reviewer, /action: "reject",\s*reason_code: "unclear_or_personal_accusation"/);
  assert.match(reviewer, /"targeted_harassment"/);
  assert.match(reviewer, /"negative_personal_call"/);
});

test("only serious hate, discrimination, threats and severe targeted harassment map to human review", () => {
  assert.match(reviewer, /const highRiskCodes = new Set\(\[\s*"hate_or_discrimination",\s*"threat_or_intimidation",\s*"severe_targeted_harassment"/);
  assert.match(reviewer, /\["manual_review", "reject"\]\.includes\(String\(decision\)\) && highRiskCodes\.has/);
  assert.match(reviewer, /"hate_or_discrimination"/);
  assert.match(reviewer, /"threat_or_intimidation"/);
  assert.match(reviewer, /"severe_targeted_harassment"/);
});

test("provider outages hold ideas for review", () => {
  assert.match(reviewer, /if \(!apiKey\) return unavailable\("missing_api_key"\)/);
  assert.match(reviewer, /action: "pending",\s*reason_code: code/);
  assert.doesNotMatch(reviewer, /safe_local_fallback/);
  assert.match(reviewer, /return unavailable\("openai_invalid_response"\)/);
});

test("serious idea findings are recorded as higher-severity safety signals", () => {
  assert.match(moderator, /hate_or_discrimination"\) \{\s*await writeSafetySignal\(safetyContext, "hate_or_discrimination", "high"\)/);
  assert.match(moderator, /threat_or_intimidation"\) \{\s*await writeSafetySignal\(safetyContext, "threat_or_intimidation", "high"\)/);
  assert.match(moderator, /ideaReview\.reason_code === "serious_hate_or_threat"/);
  assert.match(moderator, /isThreat \? "threat_or_intimidation" : "hate_or_discrimination"/);
  assert.match(moderator, /severe_targeted_harassment/);
});
