# Cloudflare Pages deployment

## Status and approvals

The private GitHub repository
[VishnuVennavaramPG/personal-ledger](https://github.com/VishnuVennavaramPG/personal-ledger)
has been created with approval and is configured as the local `origin` remote.
The original project was committed and pushed to `main` with approval.
Cloudflare Pages is connected and live at
<https://personal-ledger-883.pages.dev>; the user confirmed phone-browser access.
The user approved committing/pushing the tested authentication changes and
confirmed the invitation SQL and production public build variables are saved.
The authentication build is deployed: matching production assets and the Google
sign-in screen were verified without configuration alerts. Approved Google
sign-in and uninvited denial are user-confirmed.
Do not upload ledger exports or secrets. A private repository does not make
the deployed website or its JavaScript private.

The live deployment includes login. Admin controls and manual cloud sync are
local, uncommitted changes; deployment remains deferred. Different devices
retain separate ledgers unless explicit first-sync setup is completed.
Current local entries are dummy data; leave them untouched.

Migrations 006-008 have been applied after verifying existing 001-005 schema,
repairing the previously absent CLI migration history and checking history now
lists 001-008. Anonymous snapshot/setup/storage probes are denied as expected.
Authenticated hosted write/Storage end-to-end, concurrent-client and two-device
recovery checks are still required. The app has not been run against hosted
financial data. Do not activate sync on real records merely to validate a
deployment.
The local database is now v14. Close older tabs before upgrade; old v12/v13
builds cannot open a v14 database, so a code-only rollback may lock access.
Never delete local data as an upgrade/rollback workaround.

## Pages settings

Connect the approved private repository using Cloudflare Pages Git integration.

| Setting | Value |
| --- | --- |
| Framework preset | Vite |
| Production branch | `main` |
| Root directory | Repository root (leave blank) |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node.js | 24, pinned by `.node-version` |
| App environment variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |

Keep dependency installation enabled and include `package-lock.json`.
Do not omit development dependencies: TypeScript and Vite are build tools.
Never put secrets in `VITE_*` variables; Vite embeds these values in public JS.
No Wrangler configuration, custom domain or server is needed for this static
Pages deployment. Use the provided HTTPS `*.pages.dev` origin initially.
Follow [authentication setup](./authentication.md) to apply the invitation SQL
and configure the two public build variables before deploying the login build.
Google secrets, database credentials and service-role keys must never be used
as Pages frontend build variables.

## Before uploading

1. Review `git status --short`, including untracked application files. The
   working tree contains substantial existing work; do not discard it.
2. Confirm `.env` files, credentials, local exports and automation output are
   excluded. `.gitignore` does not remove already tracked files and is not a
   secret scanner. Review the proposed commit before approving it.
3. Run `npm test`, `npm run lint`, and `npm run build`.
4. Deploy only the generated `dist` output, not the repository as static files.

## Root paths and offline behavior

This app must be served at the site root, not under a repository-name prefix.
Vite uses its default `/` base. The manifest ID, scope and start URL are `/`;
the service worker registers at `/sw.js`, and icons use root-relative paths.
The worker caches HTML and built `/assets/` files, not IndexedDB financial data.
It does not cache cross-origin Supabase requests or API responses.
Online authentication and invitation verification are required to open the
ledger after every reload. Offline startup can show the cached shell only;
local operations remain available in an already-open verified session.

`public/_headers` is copied to the output and tells Pages to revalidate HTML,
the manifest and service-worker script. Vite preview does not apply Pages
header rules; check response headers on the actual deployment.

The service worker does not force a page reload on updates. Verify a new build
online and reopen/reload it before testing offline. Physical iPhone installation,
offline recovery and update behavior still require device testing.

## After deployment

1. Check `/`, `/manifest.webmanifest`, `/sw.js`, all manifest icons, and the
   hashed JS/CSS linked by the page return successfully over HTTPS.
2. Check `/sw.js` and HTML responses revalidate rather than remain stale.
3. Verify all eight sections, a dummy save/reload, and test backup/restore.
4. Verify approved/denied Google accounts and account data separation using
   [the authentication checklist](./authentication.md#verification-before-inviting-others).
   Visit online, wait for service-worker activation, then test offline shell
   reopening and explicit locked access without network.
   On iPhone Safari, test Share > Add to Home Screen.
5. Keep production on a stable origin; preview URLs have separate browser data.

## Updates and rollback

After Git integration is configured, approved pushes to `main` trigger
production builds; check the Pages build result before calling an update live.
Use branch previews to check changes first. For rollback, select a previous
successful production deployment in Pages and use its rollback action. Then
verify the running app online and after reopening: existing service-worker
caches can outlive a deployment change. Rollback changes code, not stored data;
database migrations must remain compatible with older running tabs/builds.
