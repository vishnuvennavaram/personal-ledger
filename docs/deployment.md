# Cloudflare Pages deployment

## Current state

The repository is hosted at <https://github.com/vishnuvennavaram/personal-ledger>.
The existing Pages site is
<https://personal-ledger-883.pages.dev>. The production login and local **Erase**
control are live. Verify each latest Pages build before treating new changes as
live. Do not upload exports, secrets or real ledger data. A private repository does not make the deployed site or JavaScript
private.

## Build settings

| Setting | Value |
| --- | --- |
| Framework | Vite |
| Production branch | `main` |
| Root directory | Repository root |
| Build command | `npm run build` |
| Output directory | `dist` |
| Node.js | 24 (`.node-version`) |
| Public build variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |

Keep dependency installation enabled and commit `package-lock.json`. TypeScript
and Vite are build dependencies. Never set service-role keys, Google secrets or
database credentials as `VITE_*` variables. No server, Wrangler config or
custom domain is required. See [authentication](./authentication.md) for OAuth
and invitation setup.

## Before deploying

1. Review `git status --short`, including untracked files; do not discard
   existing work.
2. Check that secrets, exports and local automation output are excluded.
   `.gitignore` does not remove already tracked files or scan for secrets.
3. Run `npm test`, `npm run lint` and `npm run build`.
4. Review and approve the changes before pushing. Deploy the generated `dist`
   output through Pages, not the repository as static files.

## Paths, cache and offline use

Serve the app at `/`, not a repository subpath. The manifest and service worker
use root paths. The worker caches the app shell and built assets, not IndexedDB,
Supabase requests or API responses.

Each fresh page load requires online account and invitation verification.
Offline startup can show the cached shell only; an already-open verified ledger
can still save locally. Pages applies `public/_headers`; Vite preview does not.
Check response headers on the deployed site. The service worker does not force a
reload after updates.

## After deployment

1. Verify `/`, the manifest, `/sw.js`, icons and linked JS/CSS over HTTPS.
2. Confirm HTML and service-worker responses revalidate.
3. Test all sections, dummy save/reload, CSV/PDF export, approved/denied sign-in
   and account isolation.
4. After one successful online visit, test offline shell reopening and locked
   access. On iPhone, test Share > Add to Home Screen.
5. Keep production on a stable origin; preview URLs use separate browser data.

## Updates and rollback

Approved pushes to `main` trigger production builds. Check build status before
calling a change live; use branch previews first. After a repository transfer,
grant the Cloudflare GitHub App access under the new owner and reconnect the
repository in the existing Pages project's **Settings > Build > Git repository**.
Keep the same Pages project and URL to preserve access to existing browser data.
Roll back through the Pages
deployment controls, then verify the site online and after reopening. A rollback
changes code, not stored data. Close old tabs before database upgrades: IndexedDB
v15 cannot be opened by older builds. Never clear browser data as a rollback
workaround.
