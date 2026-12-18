import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canSkipTrustedSchoolPhotoReview } from "../../supabase/functions/fam-listing-image-worker/photo-review-policy.js";
import { canSkipListingImageReview } from "../../supabase/functions/submit-content/photo-review-policy.js";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("no school role bypasses photo review", () => {
  for (const role of ["student", "school_admin", "council_member", "unknown"]) {
    const profile = { role, school_id: "school-1" };
    assert.equal(canSkipListingImageReview(profile, "private-photo"), false);
    assert.equal(canSkipTrustedSchoolPhotoReview(profile, { school_id: "school-1" }), false);
  }
  assert.equal(canSkipListingImageReview(null, null), false);
  assert.equal(canSkipTrustedSchoolPhotoReview(null, null), false);
});

test("submission and worker always pass the staged image to moderation", () => {
  const submit = read("supabase/functions/submit-content/index.ts");
  const worker = read("supabase/functions/fam-listing-image-worker/index.ts");
  assert.doesNotMatch(submit, /bypassPhotoAiReview|canSkipListingImageReview/);
  assert.doesNotMatch(worker, /trustedRoleBypass|shouldBypassPhotoAiReviewForTrustedRole/);
  assert.match(worker, /await callAvatarModeration\(task, signedUrl\)/);
  assert.match(worker, /await callModeration\(task, signedUrl\)/);
});
