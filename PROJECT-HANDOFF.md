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
| 3 | Invite-only login and private cloud data | Google login deployed and confirmed on the invited test account; migrations 001-008 applied; hosted API/Storage smoke checks passed; cross-account isolation remains pending |
| 4 | Offline synchronization and existing-data migration | Atomic first-sync setup and manual sync controls implemented/tested locally; hosted low-level record/Storage smoke checks passed; hosted first-sync, end-to-end client sync and two-device verification remain pending |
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
  login build. The user subsequently confirmed successful approved Google login
  and an uninvited account seeing “Invitation required”.
- Authentication commit `db65f22` was pushed to `main`. Cloudflare served its
  matching built assets and v4 service worker; the production browser showed
  “Sign in with Google” with no configuration alerts. Approved login and
  uninvited denial are user-confirmed; two-approved-account data separation and
  revocation still need live tests.
- Small admin feature requested: manual email approval and revocation, no request
  inbox. Implemented locally with a second SQL migration assigning the existing
  `vennavaram45@gmail.com` account's UUID as administrator. The panel lists
  invitations and approves/revokes through server-authorized RPCs. Admin
  self-revocation/promotion is not available; no financial/cloud sync changes.
  The user confirmed applying the administrator migration and seeing the panel
  locally. Deployment is deliberately deferred: no commit/push until approval.
  Validation: 403 tests pass, including ordinary/anonymous RPC denial, admin
  approval/revocation, invalid input and admin self-revocation protection.
  Lint and production build pass (existing bundle-size warning only).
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

- User confirmed financial records must be private even from the membership
  administrator and chose automatic last-write-wins for competing edits.
  Ordering is last server-accepted write, not device clocks; late offline edits
  can replace earlier server versions.
- Added a local-only third SQL migration for owner/membership-protected JSON
  record envelopes, server revisions/timestamps and deletion tombstones.
  [Cloud storage details](./docs/cloud-storage.md) document semantics and limits.
  The user confirmed applying it remotely; the app is not connected to these
  tables and no financial uploads occur.
  All 14 database tests pass, including owner isolation, no administrator
  override, revoked-member denial, immutable owner/server fields and tombstones.
  Lint and build pass (existing bundle-size warning only).
- Added a fourth migration for a private attachment bucket: matching 10 MiB
  PDF/image limits, owner/verified-membership policies and immutable version
  paths. Restrictive policies guard against unrelated broad storage policies.
  No client upload/download or metadata/sync integration is implemented.
  The user confirmed applying this migration remotely. See the cloud storage guide for the
  local test scope and required hosted Storage API tests.
- Added a fifth migration locally for atomic, owner-scoped retry-safe record
  batches with persisted operation receipts, per-account transaction locking,
  1000-change/2 MiB request limits and direct-write privilege revocation.
  Exact retries return the original receipt without overwriting newer saves;
  UUID reuse with a different payload fails. Receipts currently retain complete
  input JSON without expiry; storage/compaction policy and hosted concurrency
  tests are required before enabling sync. The app does not call the RPC, and
  the user confirmed applying the migration remotely.
- The version-13 stage added an empty account-local `syncOutbox`; no backfill
  or automatic upload is performed. A tested internal helper writes validated
  financial changes and frozen operation payloads atomically and lists pending
  operations in insertion order. All repository saves/deletions, automatic
  reconciliation/archiving, attachments and restore now use an atomic write/queue
  wrapper. Before/after snapshots of affected stores detect actual mutations;
  no-op reads do not enqueue writes. Queue errors roll back the entire operation.
  Pending attachment changes retain Blobs/deletion markers in the same operation
  as financial mutations; the future uploader must not submit a financial subset.
  The internal uploader, acknowledgment and snapshot reconciliation are now
  implemented/tested locally; UI/controller integration was completed in the
  later stage below. It has not been run against the hosted project. Explicit
  sync consent and complete baseline initialization remain mandatory.
  Integration validation: all 446 tests pass, including queue failure rollback,
  all financial modules, automatic writes, attachment byte retention/cascades,
  competing local edits, archived SIP/home-loan restore and oversized restore
  rejection. Lint and build pass (existing bundle-size warning only).
  Version-12 rollback code cannot open upgraded databases; preserve data and
  account for old tabs when deployment is eventually approved.
- Added sixth/seventh migrations locally for document metadata validated at
  batch commit and an owner-scoped consistent cloud snapshot RPC with a 16 MiB
  cap. Neither migration has been applied remotely. File bytes upload through
  the Storage API before metadata/financial records commit as a single batch.
  The token-pinned transport, exact receipt validation, queue acknowledgment,
  checksum validation, domain/link validation and atomic local replacement are
  tested using local database/HTTP fixtures. UI integration followed in the
  activation stage below.
  Pending local changes or changed checkpoints prevent replacement; local
  acknowledgment/replace failures preserve pending operations and records.
  Current validation: 467 tests pass, lint and production build pass (existing
  bundle-size warning only).
- Added local-only **Prepare cloud sync** controls, pending-operation/record/file
  counts, and full-backup verification without restore or network calls.
  Verification compares every current record and attachment byte, validates
  domain links and rejects concurrent saves/account changes. A complete
  in-memory review includes unchanged records absent from the queue without
  altering frozen pending IDs/payloads. This is not a staged baseline, durable
  checkpoint, consent or upload authorization.
  The user selected explicitly choosing which complete ledger replaces the
  other when local and cloud data both exist. Both directions are previewed,
  with no default or persisted consent. At this stage activation was unavailable;
  the subsequent stage below adds the conditional protocol and final setup.
  No actual cloud inspection/upload, replacement, commit or deployment occurred.
  Validation: all 479 tests pass; lint, production build and `git diff --check`
  pass (existing bundle-size warning only). Integrated-browser fixture checks
  were inconclusive; no physical-device or visual-layout verification is claimed.
- The user asked about using APIs rather than repeated manual SQL. Normal
  uploads/downloads already use Supabase RPC/Storage APIs. Group remaining schema
  changes into a reviewed authenticated migration workflow; reconcile manually
  applied migration history before using CLI `db push`. No privileged credentials
  should enter frontend code or chat.
- User requested completing atomic replacement, final setup and sync controls
  without further clarification. Implemented migration 008 (not remotely
  applied): exact-snapshot conditional replacement/cloud adoption, durable
  owner-scoped setup receipts, normal-write UUID collision protection and
  server-confirmed cancellation that blocks late requests. Last-server-save-wins
  still applies after setup; exact retries never overwrite subsequent writes.
- Added a durable setup/manual controller and **Cloud synchronization** UI.
  Startup only reads local status. Users explicitly review both complete ledgers,
  download/reselect both portable backups (all records/file bytes checked), choose
  a source with no default and confirm replacement/closure of unsaved forms.
  Complete unchanged records are included, not just queued edits. Local winners
  replace the complete cloud ledger, tombstoning removed keys; cloud winners
  replace local records and the outbox only after the setup acknowledgment.
  No merge is attempted. Empty ledgers require the same explicit source choice.
- IndexedDB is now **v14**, adding `syncControl` without changing existing
  records or queued IDs/payloads/Blobs. Frozen setup payload, expected snapshot,
  local checkpoint, chosen records and attachment bytes persist before upload.
  Staging checks records/outbox; financial writes/reconcilers are locked while
  setup is unresolved. Local replacement, queue disposition and activation
  commit atomically. Network, acknowledgment, account or quota failures retain
  the staged attempt. Retry finishes the same operation after reload; safe
  cancellation unlocks edits only if the server guarantees no commit occurred.
- Successful setup starts paused. Resume does not upload: **Sync now / Retry**
  explicitly runs sync after warning about unsaved drafts. Pending counts,
  last success, errors and Pause are visible. No background/focus/online upload
  scheduling is enabled. Web Locks serialize sync/setup/review per account
  across tabs; missing support/held locks fail explicitly. Tokens are pinned
  after an online owner check. In-flight accepted requests cannot be undone,
  but pause/account checks preserve retry safety before acknowledgment/replace.
- Current first-sync preflight limit: 1000 combined saves/removals and 512 KiB
  compact desired JSON, with existing 10 MiB per file. Larger ledgers require a
  dedicated migration, not partial application. Server desired JSON is bounded
  at 1 MiB normalized and combined changes use the existing 2 MiB batch bound.
  No receipts/file GC exists; review free-tier growth before rollout.
- Current validation: 506 tests pass; lint, production build and whitespace
check pass (existing bundle-size warning). An isolated integrated-browser
fixture completed empty-ledger review, both backup checks, explicit cloud
adoption, resume, manual sync and pause using intercepted dummy-only API
responses. At 390px and 1280px there was no horizontal overflow; all displayed
buttons were at least 44px tall. Persisted activation/pause/last-success were
verified, then the dedicated random fixture database and temporary component
were removed. The original shared ledger page was not touched.
Hosted grants/MIME/concurrency and physical two-device/mobile recovery remain
unverified.
  No real records/files uploaded, remote migrations applied, commits/pushes or
  deployments performed. User-owned modification notes remain untouched.
- Keep local operations durable while offline. Queue changes, retry safely,
  prevent duplicate writes, synchronize deletions, and report sync failures
  without discarding pending data.
- Implement and test the selected automatic conflict policy with explicit sync
  status and retry safety. Do not promise immediate background sync on iOS.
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
  Insurance and Transactions, plus the Admin access page.
- Monthly outflow Trends with stacked expenses/investments bars.
- Transaction CSV export and loan-statement CSV/print/PDF actions.
- Confirmation popups before CSV downloads and print/PDF.
- Account-bar Access/Sync popups and confirmed central refresh; backup controls
  are compact and sit above the tabs.
- Monthly Outlook is the default landing page, with 60-day insurance renewal
  reminders. Amount inputs round decimal entry to whole rupees.
- Admin tab supports invitation approval/revocation. Cross-account hard reset
  remains blocked until a server-authorized endpoint is available.
- Refresh resets filters/selections; open unsaved forms remain protected.
- Compact loan statements and shared green styling.

## Explicitly out of scope

- Savings and income trends.
- Assets and net-worth tracking.
- Further Credit Card enhancements unless requested.

## Sync rollout status and next steps

Rollout update: the user requested finishing sync rollout. Treat this as approval
to proceed with reviewed migrations and dummy-only hosted verification, not as
permission to upload existing financial records or deploy unreviewed changes.
Authenticated Supabase CLI access is configured. Remote inspection confirmed
001-005 objects but found no migration-history table. Repaired only migration
history for those already user-confirmed-applied versions, then applied 006-008
with `db push`; verified the hosted history lists 001-008 and functions,
tables and policies exist. Anonymous snapshot/setup RPCs return 401; anonymous
Storage insert is denied by RLS (error body 403). A synthetic invited identity's
membership and empty snapshot passed in a rollback-only SQL transaction.

On 26 October 2026, the user confirmed successful Google login as
`vennavaramrenuka@gmail.com` and approved disposable record and Storage API
tests. The authenticated snapshot matched the signed-in owner and was empty.
A synthetic transaction batch returned the same receipt on exact retry, then
was tombstoned; the account now has zero live records and one synthetic
tombstone, with two permanent write receipts. A 124-byte PDF test object was
uploaded and downloaded with matching bytes/checksum; a duplicate upload was
rejected. A client DELETE call returned HTTP 200, but the object remained
downloadable, so it was not cleaned up and remains in private Storage. No
existing financial records were read, uploaded, or changed.

These were low-level hosted API smoke checks only: the live build still says
cloud sync is not built yet. First-sync setup/replacement, the deployed sync
controller, cross-account isolation, lost-response recovery, concurrent-client
behavior, two-device/mobile recovery and PWA recovery are not verified. Do not
claim hosted end-to-end sync is verified or deploy activation before those
checks. The user's UI requests are captured in [modififcations.md](./modififcations.md)
and are implemented locally. They passed 511 tests, lint and a production
build, but have not been deployed. The Admin page supports server-authorized
invitation management; cross-account hard reset remains blocked because no
server endpoint safely resolves and deletes another user's complete ledger and
attachments. Do not implement that as a browser-side delete. `gh` is signed
out; git origin read access works, but push permission is unverified.

The user confirmed the invitation migration, first allowlist email and public
Pages variables, and approved the authentication deployment. The build is live
and approved Google login/uninvited denial are user-confirmed. The second admin
migration is user-confirmed applied; the panel is visible locally, with deployment
explicitly deferred. The third private-record migration is user-confirmed
applied, as are the fourth attachment and fifth batch migrations. Repository
queue integration and the internal metadata/upload/acknowledgment/download engine
are implemented locally. Conditional complete-ledger first-sync replacement,
both-backup review/final consent and manual sync pause/retry/status controls
are now implemented/tested locally, including durable failures/retries and
cross-tab/account guards. The dedicated invited Google test account has passed
login plus low-level authenticated batch retry/tombstone and private Storage
upload/download smoke checks; one synthetic tombstone, its two receipts and one
small immutable Storage object remain. The UI milestone is complete locally;
no commit, push or deployment has been made. Next complete first-sync and
end-to-end manual sync tests, cross-account privacy, two-device/mobile recovery
and PWA checks before deployment. Design a reviewed server-side hard-reset
operation before offering cross-account data deletion. Do not use the
administrator's ordinary account or import actual financial records during
testing. Review quota/oversized errors and old-tab compatibility; no automatic
upload is scheduled. Do not add WhatsApp before synchronization safeguards
and recovery checks.
