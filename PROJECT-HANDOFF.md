# Personal Ledger - Handoff

Updated: 26 October 2026.

## Goals and decisions

- The app should work on mobile and web, support multiple invited users, and
  keep each user's financial records private from other users.
- Use Cloudflare Pages for the static React/PWA frontend and connect it to a
  private GitHub repository for build-and-deploy on updates.
- Target 10-30 invited users. Free plans only; no custom domain needed.
  Pause/migrate rather than pay if free-tier terms or limits change.
- Use Supabase Auth and PostgreSQL with Row Level Security (RLS) for
  invite-only accounts and user-scoped data. Keep secrets and privileged
  operations out of frontend code.
- Preserve offline use with durable local changes and retry-safe cloud sync.
- WhatsApp entry is a later feature: process payment confirmations and chit
  amounts through a secured server-side integration, with account/phone
  verification and confirmation for ambiguous messages.
- Do not provision cloud resources, incur paid costs, publish the repository,
  or send existing ledger data to a service without explicit approval.

## Roadmap

| Priority | Task | Status |
| --- | --- | --- |
| 1 | Private repository and automatic HTTPS deployment | Live on Cloudflare Pages; phone-browser access confirmed |
| 2 | Verify PWA install, offline use and backup on mobile | Earlier automated shell checks pass; physical install/update/recovery checks pending |
| 3 | Invite-only login and private cloud data | Login build deployed; production sign-in screen verified; SQL/first invitation and Pages variables user-confirmed; live OAuth tests pending; financial cloud RLS/storage not built |
| 4 | Offline synchronization and existing-data migration | Not started |
| 5 | WhatsApp payment/chit entry | Deferred until secure accounts and sync are ready |

### Completed locally: backup and PWA implementation

- Full JSON backup covers module records, links and loan attachments. Restore
  merges, skips exact duplicates, rejects conflicting IDs and never replaces
  or deletes existing records.
- IndexedDB tests pass for backup round-trip with a loan attachment, identical
  duplicate skipping, unsupported/malformed backup rejection and conflict
  rejection without partial writes.
- The PWA manifest and app-shell service worker are implemented. Browser-based
  checks passed; physical-device verification is scheduled after HTTPS hosting.
- Browser-emulated 390 x 844 mobile viewport verified: navigation wraps without
  horizontal overflow, and workspace touch targets meet the 44px minimum.
- Production preview verified manifest/icons, service-worker activation,
  app-shell asset caching and reopening after the preview server stopped, with
  no runtime console errors. This is not a substitute for physical-device
  checks.

### 1. Private repository, hosting and HTTPS

- Local deployment settings and verification steps are recorded in
  [docs/deployment.md](./docs/deployment.md). The original deployment is live at
  <https://personal-ledger-883.pages.dev>. Phone access is user-confirmed.
- Current local records are dummy data; the user does not need them migrated.
  Leave the original browser data untouched.
- Create or identify a private GitHub repository and configure Cloudflare Pages
  to build and deploy from Git pushes. Private repository created:
  [VishnuVennavaramPG/personal-ledger](https://github.com/VishnuVennavaramPG/personal-ledger).
  The local `origin` remote is configured and `main` was pushed with approval.
  The complete app is committed; exports, secrets and generated Playwright
  files were excluded. Cloudflare Pages is connected to `main`.
- Confirm the repository visibility and hosting account with the user before
  connecting or publishing anything. Do not make the source public.
- Verify HTTPS, deployment previews/updates, and the deployed web app.
- Existing IndexedDB data belongs to its current browser origin and will not
  automatically appear at the hosted URL. Back up and verify records before
  changing origins; do not clear the existing browser data.

### 2. Verify PWA and backup on target devices

- Once an HTTPS deployment exists, install/Add to Home Screen and verify app
  updates and offline reopening on iPhone Safari and other target mobile
  browsers.
- Verify on physical devices: install/Add to Home Screen, reopen with
  network disabled after one successful online visit, make a local
  change, and export/restore a test backup without disturbing real records.
- Complete a backup recovery check on mobile; CSV exports remain limited and
  cannot restore the app.
- Authentication changes offline behavior: a fresh page requires online account
  and invitation verification; only the cached shell reopens offline. A ledger
  already open after verification supports local offline operations. Secure
  offline unlocking is not implemented.

### 3. Invite-only authentication and private cloud data

- Free Supabase project and Google OAuth provider/redirect setup are reported
  complete by the user. Google sign-in was selected over email/password.
- Local implementation: verified Google session, server-managed invitation RPC,
  failure-closed gate, immediate sign-out lock and per-account IndexedDB.
  Account changes require a reload to discard pending old-account operations.
  Existing dummy data is untouched; no financial uploads occur.
- [Authentication setup](./docs/authentication.md) records the SQL migration,
  administrator allowlist queries, public Pages build variables and test steps.
  The migration is tested locally with PostgreSQL roles/auth-table stubs.
  The user confirmed successful remote SQL application, first invitation insert
  and production Pages public variables, and approved committing/pushing the
  login build. Live OAuth and actual Google identity fields remain unverified.
- Authentication commit `db65f22` was pushed to `main`. Cloudflare served its
  matching built assets and v4 service worker; the production browser showed
  “Sign in with Google” with no configuration alerts. Actual Google login,
  invitation RPC and account isolation still need live account testing.
- Validation: 393 tests pass, lint and production build pass (bundle-size
  warning only). Isolated production browser checks confirm the signed-out
  screen opens no financial database, 390px layout has no horizontal overflow,
  buttons meet 44px, and the cached login shell reopens with the preview stopped.
- Invite-only means application access: uninvited Google users may create an
  Auth identity but cannot open the ledger. Local namespaces are not encryption
  or protection against the owner of the browser profile.
- Add authentication and user ownership to every financial module, including
  attachments and linked records. Enforce isolation with RLS policies for all
  read/write operations; frontend filtering is not a security boundary.
- Keep Supabase service-role keys and other secrets server-side. Test that one
  user cannot read, change or delete another user's records or attachments.
- Document any free-tier limitations, backup guarantees and recurring costs
  before treating cloud storage as the sole durable copy.

### 4. Offline synchronization and data migration

- Keep local operations durable while offline. Queue changes, retry safely,
  prevent duplicate writes, synchronize deletions, and report sync failures
  without discarding pending data.
- Specify and test conflict detection/resolution; do not silently overwrite
  financial records. Do not promise immediate background sync on iOS.
- Design a reviewed migration from the current browser-only database to the
  signed-in user's cloud account. Require a verified backup, preview/validate
  imported records, preserve links and attachments, and make retries safe.
- Never upload current local records without the user's explicit approval.

### 5. WhatsApp entry

- Consider WhatsApp Business/Meta integration only after invite-only accounts,
  ownership checks and cloud sync are secure.
- Use a secured server-side webhook; verify the sender's WhatsApp number is
  linked to the correct invited user. Never trust message text as identity or
  authorization.
- Support payment confirmations and chit amounts with clear parsing,
  duplicate prevention and an explicit confirmation flow for ambiguous or
  financially consequential entries. Keep an auditable source/reference.
- Explain data sharing with WhatsApp/Meta and confirm setup requirements and
  possible costs before enabling the integration.

## Completed scope

- All eight financial sections: Monthly Outlook, SIP, CC, Chits, Loans, P2P,
  Insurance and Transactions.
- Monthly outflow Trends with stacked expenses/investments bars.
- Transaction CSV export and loan-statement CSV/print/PDF actions.
- Confirmation popups before CSV downloads and print/PDF.
- Refresh resets filters/selections; open unsaved forms remain protected.
- Compact loan statements and shared green styling.

## Explicitly out of scope

- Savings and income trends.
- Assets and net-worth tracking.
- Further Credit Card enhancements unless requested.

## Recommended next task

The user confirmed the invitation migration, first allowlist email and public
Pages variables, and approved the authentication deployment. The build is live
and the production login screen is verified. Next verify live Google
login, denial, revocation and separate-account local data on phone/desktop.
Financial cloud schemas, owner/membership RLS, private attachment storage and
safe durable sync remain the next implementation milestone. Do not invite real
financial use or add WhatsApp before those safeguards and recovery checks.
