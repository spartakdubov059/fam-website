import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canSkipListingImageReview } from "../../supabase/functions/submit-content/photo-review-policy.js";

const submit = readFileSync(new URL("../../supabase/functions/submit-content/index.ts", import.meta.url), "utf8");

test("all roles require photo moderation", () => {
  for (const role of ["student", "school_admin", "council_member", "unknown"]) {
    assert.equal(canSkipListingImageReview({ role, school_id: "school-1" }, "private-photo"), false);
  }
  assert.equal(canSkipListingImageReview(null, null), false);
});

test("listing sends the staged image to moderation and queues pending decisions", () => {
  const branch = submit.slice(submit.indexOf('if (kind === "listing") {'), submit.indexOf('if (kind === "idea") {'));
  assert.ok(branch.includes("const moderation = await moderate("));
  assert.ok(branch.includes("        imageUrl,"));
  assert.ok(branch.includes('rpc/enqueue_listing_manual_review'));
  assert.ok(branch.includes('moderation.action !== "ok" || moderation.degraded'));
  assert.ok(!branch.includes("bypassPhotoAiReview"));
});

test("all avatars pass through the private queue after quota checks", () => {
  const branch = submit.slice(submit.indexOf('if (kind === "avatar") {'), submit.indexOf("const quotaResult"));
  assert.ok(branch.includes('rpc/consume_content_quota'));
  assert.ok(branch.includes('p_kind: "listing"'));
  assert.ok(branch.includes('await removePendingAvatarImage(imageUrl, userId)'));
  assert.ok(branch.indexOf('rpc/consume_content_quota') < branch.indexOf('rpc/enqueue_avatar_image_moderation_task'));
  assert.ok(!branch.includes("publishPendingAvatarImage("));
});
