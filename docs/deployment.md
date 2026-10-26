# Cloudflare Pages deployment

## Status and approvals

The private GitHub repository
[VishnuVennavaramPG/personal-ledger](https://github.com/VishnuVennavaramPG/personal-ledger)
has been created with approval and is configured as the local `origin` remote.
The project has been committed and pushed to `main` with approval. No Cloudflare
project is configured; obtain approval before Cloudflare account/project
creation or connection.
Do not upload ledger exports or secrets. A private repository does not make
the deployed website or its JavaScript private.

This deployment serves the local-first app only: no login, cloud database or
sync exists yet. Different browsers/devices have separate ledgers. Current
local entries are dummy data and need not be migrated; leave them untouched.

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
| App environment variables | None required currently |

Keep dependency installation enabled and include `package-lock.json`.
Do not omit development dependencies: TypeScript and Vite are build tools.
Never put secrets in `VITE_*` variables; Vite embeds these values in public JS.
No Wrangler configuration, custom domain or server is needed for this static
Pages deployment. Use the provided HTTPS `*.pages.dev` origin initially.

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
4. Visit online, wait for service-worker activation, then test offline reopening.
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
