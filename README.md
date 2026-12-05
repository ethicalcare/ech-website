# Ethical Care at Home website

Main website repository: https://github.com/ethicalcare/ech-website

Edit website pages and assets in `site/`. Run `npm run build` to validate the source and create `dist/`. Cloudflare Pages serves static files from `dist/` and builds the server endpoint from `functions/`. It contains no development scripts, repository documents or local reports.

## Local development

Use Node.js 22.

```sh
npm ci
npm run build
npm run dev
```

The local website opens at http://127.0.0.1:4197/. Rebuild after editing files. Do not edit `dist/` directly.

Review pages through the running server, for example `http://127.0.0.1:4197/services/` or `http://127.0.0.1:4197/contact/`. Opening an `index.html` file directly or viewing it on GitHub does not serve the website. Keep `index.html` as each page's filename; use the directory URL in the browser. The local server redirects missing trailing slashes and explicit `index.html` URLs to the directory address. Do not put localhost addresses into website navigation: the same links must work on local previews and the hosted site.

`npm run check` validates page structure, metadata, links, images, structured data and the canonical sitemap inventory. Every build runs the checks, and GitHub runs the build for pushes and pull requests. Image checks reject unnecessary embedded metadata.

## Deployment

Cloudflare Pages project: `ech-website`. Review URL: https://ech-website-81b.pages.dev/ . Framework: None. Root directory: repository root. Build command: `npm run build`. Output directory: `dist`. Node.js: 22.

Automatic production and preview builds are disabled. GitHub pushes save code without publishing. Deploy deliberately after review and verification. The site remains in review with page-level `noindex`. Crawling is allowed so search engines can read that instruction. Review builds omit the production sitemap. Access protection is separate from indexing.

`site/sitemap.xml` is the checked canonical route inventory. On an approved public launch, the build creates the production sitemap from the actual output pages, without guessed modification dates. Enable `indexing` in `site.config.json` only after completing the launch checklist. Cloudflare production builds on `main` then generate indexable pages and the production sitemap. Local builds remain nonindexable unless explicitly run with `SITE_BUILD_MODE=production`. Generated `_headers` keep both the project and deployment-specific Pages hostnames nonindexable, including when the company domain is public. `_redirects` preserves the mapped legacy business URLs. Confirm these controls through hosted HTTP responses after deployment. Resource guides use Ethical Care at Home as their organizational author. Record their actual first-publication dates at launch; do not invent personal reviewers or stagger dates artificially. Dates remain fixed on later builds unless an actual article update warrants a modification date. Preview builds retain page-level `noindex` even when public indexing is enabled.

## Contact email

The contact form posts to `/api/inquiry`. The Cloudflare Pages function validates the input and a single-use Turnstile token, then sends a plain-text notification through Brevo to the configured inbox. A validated visitor email becomes Reply-To; phone-only inquiries include the callback number in the body. There is no CRM or database dependency, no marketing subscription, and no email sent back to visitors automatically.

Configure these variables in the Pages Production environment before enabling delivery:

| Variable | Storage | Value |
|---|---|---|
| `INQUIRY_ENABLED` | Text | Keep `false` until sender setup and delivery testing are ready; `true` enables sending. |
| `INQUIRY_ORIGINS` | Text | Exact HTTPS website origins, comma-separated. |
| `INQUIRY_FROM_EMAIL` | Text | Verified company sender address. |
| `INQUIRY_TO_EMAIL` | Text | Monitored company inbox. |
| `TURNSTILE_SITE_KEY` | Text | Widget site key restricted to the website hostname. |
| `TURNSTILE_SECRET_KEY` | Secret | Widget validation secret. |
| `BREVO_API_KEY` | Secret | Dedicated website delivery key. |

Keep secrets out of code, local reports and Git. Preview environment delivery is disabled unless deliberately configured. Changes to Pages variables take effect on the next deployment. Before public launch, complete Brevo account verification, domain authentication and a real inbox receipt test. The Cloudflare review site now uses this integration; the company domain has not been moved. A labelled review submission reached the company inbox with SPF, DKIM and DMARC passing.

Run `npm test` for validation, origin restrictions, token rejection/replay, recipient routing and provider failure checks. These tests mock providers and do not establish live receipt. For local UI review, `npm run dev` serves the website with sending unavailable; phone and email links remain usable. For complete local function testing, use a Pages-compatible runtime and separate test credentials. Do not put production secrets in browser code.

Only `/api/inquiry` invokes a Pages function. Existing static page requests remain static. The function does not log message bodies or credentials. A provider acceptance is reported as submitted, not delivered or read. Ambiguous failures tell the visitor to contact the team before resubmitting.

## Fictional badge configuration

Fictional badges have independent application and database gates. `ECH_FICTIONAL_BADGE_ENABLED` must be exactly `true` for the hosted admin and public-status handlers; the database `public.ech_badge_demo_config` singleton `enabled` switch must also be true for database operations. The database switch defaults to false. Turning off the environment flag disables the hosted handlers only: if the database switch remains enabled, direct authorized authenticated write RPC and anonymous or authenticated status RPC calls can still reach the database. Disable the database switch separately to block those direct RPC paths, and disable the environment flag to block the hosted handlers. Keep both disabled until approved; configuration alone does not enable the feature or deploy it.

Neither gate revokes a token: database disable makes status `invalid` and blocks writes temporarily, and re-enabling can make an otherwise active, eligible token `active` again. The environment gate instead makes the hosted status endpoint unavailable. Explicit revocation, replacement, or loss of staff eligibility permanently invalidates the old token; re-enabling a gate or restoring eligibility does not restore it. A later issue creates a new token. Unknown tokens also report `invalid`, so that response alone does not distinguish these cases.

Before any approved enablement, set `ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN` to exactly `https://ethicalcarehome.ca`, the canonical origin in `site.config.json`, distinct from `ADMIN_ORIGIN`. The handler rejects any other value, including alternate HTTPS sites, credentials, trailing slash, path, query or fragment. Confirm that the official origin is reachable by badge recipients and serves the public verification page. A future canonical origin change requires reviewing and updating the handler and its tests as well as site configuration.

The fictional badge admin GET requires an active authenticated staff session with `users.manage`. When enabled and correctly configured it returns `200` with `enabled`, `publicOrigin`, and an opaque server-derived `actorBinding`. Set `ECH_FICTIONAL_BADGE_BINDING_SECRET` to a stable, unique, high-entropy secret of at least 32 bytes across all handler instances; never expose it to the browser. Missing or short secrets fail closed. Rotating it invalidates unresolved browser receipts: resolve them before rotation, or handle them through an authorized operational recovery procedure. Previously saved unsigned receipts also fail closed and cannot safely be retried; do not simply discard an unconfirmed operation without reconciling it. A different signed-in account cannot retry the original account's prepared browser operation. An invalid, missing or admin-equivalent public origin fails closed with `503` and an `unavailable` error; the response is not cached. A disabled feature returns `404`, and an authenticated user without management capability receives `403`.

Action results and links are historical: a link may have been revoked or replaced; check current status before use. A successful revoke does not prove that a later issue has not occurred. The handler prepares each operation through the authenticated database RPC before the effect; the database allocates and binds its ID to the actor, subject, action and expected version. The browser stores the signed identity before sending the effect and retries that same operation after an uncertain result. A lost preparation response can leave an unused preparation, but cannot itself issue or revoke a badge. Badge commands retain their existing authorization and same-origin protections; public-origin configuration is required for POST as well as GET.

New issuance preparations require READ COMMITTED isolation and are capped at 10,000 across the database, including abandoned and completed ones; at capacity further issuance preparation fails closed. This is an operational stop, not automatic recycling. Already prepared issuance and its receipt remain retryable at capacity, and authorized revocation is not subject to the issuance cap. No records are automatically deleted. Revocation preparations and receipts remain unbounded, so availability risk remains before enablement. A business owner must decide the minimum retention period and safe reconciliation/deletion policy for terminal and abandoned records before cleanup is designed; preserve unresolved operations and separately review the policy. Do not delete records ad hoc.

## Working conventions

Pull the latest changes before editing and use a branch for each change. Review the exact staged files, full history, comments, images and build output before committing or pushing. Use concise commit messages describing the change. Preserve the configured Git author identity. Keep working notes, credentials, reports and original asset archives outside this repository.

Use pull requests for ongoing changes. Configure the Website checks workflow as a required status check on `main` when repository administration is available.

### Local Operations schedule preview

Edit the fictional scheduling behavior in `admin-src/app/shared/named-runtime.js`.
The authenticated demo imports that runtime. Generate the standalone schedule
script from the same source with:

```sh
node scripts/build-operations-preview.mjs /path/to/existing/standalone-preview
```

The command replaces only `schedule-review.js`. The standalone page continues
to use its own shell and browser storage. Serve the existing preview directory
at the same address to keep its saved examples available.
