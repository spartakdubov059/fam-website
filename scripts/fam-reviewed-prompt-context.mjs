import { checkFocusedRegressionCandidate, reviewedFocusedCases } from "./fam-focused-regression.mjs";

// These are reviewed input boundaries, independent of model-selected vectors.
const reviewedTypeCases = new Map([
  ["index.html:listingPhotoStatusText", [
    { args: [["pending"]], expected: "" },
    { args: [["manual_review"]], expected: "" },
    { args: [["failed"]], expected: "" },
  ]],
]);

export function focusedPromptContract(path, name) {
  const cases = (reviewedFocusedCases(path, name) || []).map(({ args_json, expected_json }) => ({
    args: JSON.parse(args_json), expected: JSON.parse(expected_json),
  }));
  const types = reviewedTypeCases.get(path + ":" + name) || [];
  const typeKeys = new Set(types.map(({ args }) => JSON.stringify(args)));
  return {
    reviewed_behavior_cases: cases.filter(({ args }) => !typeKeys.has(JSON.stringify(args))),
    reviewed_type_cases: structuredClone(types),
  };
}

// A candidate must satisfy every reviewed case before it is handed to full QA.
// The existing bounded subprocess evaluates only the extracted function.
export function reviewedCandidateFeedback(path, name, candidateFunction) {
  const contract = focusedPromptContract(path, name);
  const vectors = [...contract.reviewed_behavior_cases, ...contract.reviewed_type_cases];
  if (!vectors.length) return { state: "not_applicable", failed_cases: [] };
  const cases = vectors.map(({ args, expected }) => ({
    args_json: JSON.stringify(args), expected_json: JSON.stringify(expected),
  }));
  const failed = checkFocusedRegressionCandidate(candidateFunction, name, cases);
  if (!failed) return { state: "failed", failed_cases: [] };
  return {
    state: failed.length ? "failed" : "passed",
    failed_cases: failed.map(index => vectors[index]),
  };
}

export function checkReviewedCandidate(path, name, candidateFunction) {
  return reviewedCandidateFeedback(path, name, candidateFunction).state;
}
