# FAM publishing architecture

## Current state (2026-12-05)

- The public Pages URL is `https://spartakdubov059.github.io/fam-website/`.
- Repository Pages settings currently report legacy branch publishing from `main:/` with HTTPS enforced.
- Netlify `https://famru.netlify.app/` still exists and currently answers HTTP 200, but releases there are separately rate/credit limited.
- No production host, DNS record, Pages setting, Supabase setting, or database was changed while preparing this architecture.
- `index.html` still identifies Netlify as canonical/OG URL. Keep that metadata until the owner approves an address change.

## Publishing model in this branch

1. Prepare and review a change in a PR. Merging to `main` is the release consent.
2. Before enabling the new publisher, a repository owner changes **Settings → Pages → Build and deployment → Source** from **Deploy from a branch** to **GitHub Actions** and sets the repository Actions variable `FAM_GITHUB_PAGES_ACTIONS_ENABLED=true`. These settings cannot be changed safely by the available repository token and are intentionally not changed here.
3. After that one-time setup, each approved merge to `main` automatically builds an allowlisted artifact, deploys it to Pages, and compares the live files with that exact revision. Until the variable is enabled, the workflow reports a notice and does not interfere with the existing Pages source. A manually dispatched rerun also exists and requires the explicit `approve_pages_publish` checkbox.
4. The optional Netlify workflow has no push trigger and requires its own separate approval plus the `FAM_NETLIFY_PUBLISH_ENABLED=true` repository variable. Normal Pages releases do not use Netlify credentials.

This keeps PR review as the change approval and makes each production publish automatic after the approved merge. GitHub Pages' current legacy source continues publishing after merges until the owner completes the one-time switch; the action gate prevents two competing publishers.

## Old URL and domain options

`famru.netlify.app` is a subdomain owned and controlled by Netlify. It is not a DNS zone that FAM can point at GitHub Pages. A DNS CNAME cannot transfer that hostname. Netlify can serve a permanent redirect (including path and query string) from `_redirects` or a dashboard redirect, but that still requires Netlify to serve the redirect and therefore cannot be independent of Netlify availability or account limits. It also needs a successful one-time Netlify configuration/deploy. No redirect was deployed.

The dependable zero-cost fallback, if the owner approves changing the public address, is the existing GitHub Pages URL. A school-owned domain can point to Pages if the school already controls that domain and approves the DNS change; buying a new domain conflicts with the zero-budget rule. GitVerse Pages is another free static-host candidate, but it would add another publisher to maintain and has not been migrated or independently tested here.

## Routes, identity, API, cache, PWA

- FAM is a static single-page app served from `index.html`; current links use relative/static paths, and no service worker or PWA manifest was found. The Pages project prefix `/fam-website/` is part of its address.
- The application uses the existing Supabase project for server-side accounts/data. Publishing static assets does not copy or migrate the database. Browser local storage/session is origin-scoped, so a host change can require users to sign in again even though their server-side accounts remain intact.
- Signup callback code chooses the Pages origin for its email redirect. The Supabase Auth redirect allowlist is managed outside this repository and could not be inspected with the read-only access available. Before changing the canonical address, the owner must verify the Pages callback is allowed in Supabase Auth and test a synthetic signup/login.
- Public checks from this execution environment returned HTTP 200 for both static homepages. Supabase Auth health returned HTTP 401 without credentials, which confirms the endpoint responds but does not test login. These checks do not prove accessibility through every Russian ISP or mobile operator; a Russia-based probe workflow is available for that evidence.
- Netlify currently serves `Cache-Control: no-cache,no-store,must-revalidate`. GitHub Pages returned `Cache-Control: max-age=600` for the homepage on this check. There is no PWA service worker to pin old content. For broad rollouts, allow for a short CDN cache window after deployment.
- The page CSP permits Supabase endpoints and the Pages signup callback helper uses the Pages origin. Current metadata still names Netlify, deliberately pending owner approval to change the canonical host.

## Address cutover checklist (requires owner approval)

1. Confirm the Pages Actions source and run the approved publish workflow.
2. Verify the published SHA and the Pages root/assets, then run Russia-based reachability checks.
3. In Supabase Auth, confirm Site URL/redirect allowlist for the chosen Pages or school domain; perform synthetic signup, email callback, login, and session refresh.
4. Only then change canonical/OG/sitemap references and announce the new address. Keep the Netlify site available as a legacy option; optionally add a Netlify redirect only when its deployment path is available and the owner explicitly requests it.

No step in this document switches the primary address or alters production data.
