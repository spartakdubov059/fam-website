# PR 315: reproducible review checkpoint (2026-12-20)

Reviewed commit: e1c415910eb1f75b93eefebc7b47e88e72442679; deploy baseline: 6b25b2e56dcf84f94bc28cbc. NO-GO: no publication approved.

## Restore (isolated; no deploy)
1. Obtain the 444-file static snapshot from the recorded Netlify deploy and verify its origin. Snapshot is not a full backup of functions, configuration or headers.
2. Install locally: npm install --prefix .tools/netlify-cli --no-save --ignore-scripts netlify-cli@27.20.1
3. Restore a work copy of snapshot, add fam-auth-network.js and the PR scripts and netlify.toml. Never run these commands against production.
4. From work copy run ../../.tools/netlify-cli/node_modules/.bin/netlify build --offline. From workspace run .tools/netlify-cli/node_modules/.bin/netlify functions:build --src netlify-package-6b25/functions --functions .work-pr315/function-build.

## Results
- Offline build with PR config and reconstructed source: success, 184 static files including _headers. The checkout includes production snapshot index plus PR auth module; it is not a full PR checkout.
- Five TOML header blocks, zero explicit redirect blocks; actual response headers and conflict resolution are not verified. The builder also generates _headers; compare effective headers before release.
- Function separately bundled to wave-auth.zip, route /wave-auth/:operation. The default build did not include that prototype function: do not claim the offline build is a functioning proxy deployment.
- Previous CI for e1c4159: registration 50633771569, mobile 50633773176, moderation 50633771555 passed.
- Snapshot contains repository internals; the allowlist build excludes tests, scripts, supabase and docs but dynamic assets and user flows have not been comprehensively verified.
- Recovery/OTP are not routed through proxy and recovery while direct Supabase is unavailable is unconfirmed. Provider log contents, server rate limits and Russian network are unverified.

## Release gate
Verify all effective headers, function routing and application assets on an isolated local setup. Confirm privacy and IP rate limiting. Obtain owner approval before any deployment or production change. Preserve and verify baseline deployment; rollback to 6b25b2e56dcf84f94bc28cbc, taking into account that main auto-publishes and can overwrite rollback.
