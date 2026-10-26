# Project handoff

Updated: 27 October 2026.

## Goals and guardrails

- Local-first ledger for invited users; keep each account's cloud data private.
- Use Cloudflare Pages, Supabase Auth/PostgreSQL and private Storage.
- Preserve offline writes and retry-safe opt-in automatic sync.
- Do not publish the repository, incur costs, provision services or upload
  existing ledger data without explicit approval.
- WhatsApp entry is deferred until sync safety and recovery are verified.

## Current status

| Area | Status |
| --- | --- |
| Hosting and login | Cloudflare Pages login build is live; approved login and uninvited denial were confirmed. |
| Admin UI | Invitation approval/revocation is pushed; production deployment is being verified. |
| Sync | Automatic cloud-first setup and Auto sync are live. Users can turn Auto sync off. Hosted workflow testing is still pending. |
| Data deletion | Migration 009 is applied and RPC/policy verified. Local **Erase** is live in Access; server deletion still needs a disposable-account test. |
| Data safety | First login retains cloud data, applies queued local changes, and enables Auto sync. Explicit sign-out warns before erasing local data. |

Migrations 001-009 are applied remotely. Hosted smoke tests used synthetic
records and one small PDF fixture; that object and synthetic tombstone/receipts
remain. No real financial records were uploaded. Hosted end-to-end sync,
cross-account isolation and two-device recovery are not verified.

## Sync rules

- Cloud is the first-sync baseline. Apply only queued local changes in order;
  queued edits win for matching IDs and queued deletions become tombstones.
- Do not upload unqueued device-only records. Preserve them locally across later
  cloud downloads.
- Access **Erase** clears this account's local records, attachments, pending
  queue and sync state only. It does not change cloud data or sign-in, and is
  blocked during active sync or unresolved setup.
- First sync freezes its payload and operation ID, checks the reviewed cloud
  snapshot, and locks edits. On failure, retry the same operation; cancel only
  when the server confirms it never committed.
- After login, first sync retains the cloud baseline, applies queued local
  changes, and keeps unqueued device-only data local. Auto sync turns on after
  setup; edit dialogs defer automatic runs. Users can turn Auto sync off.
- Explicit sign-out warns before erasing this account's local records,
  attachments, queue and sync state. Cloud data and exports remain. Sign-out is
  blocked during sync or unresolved setup. Never discard pending operations
  without a validated server acknowledgment.
- IndexedDB is v15. Older app versions cannot open it; preserve browser data and
  close old tabs during upgrades.

## Next steps

1. Test owner-only server deletion with a dedicated account and disposable
   records/files; do not test against real financial data.
2. Complete authenticated hosted sync, cross-account isolation, concurrent
   client, failure/retry and two-device recovery tests using dummy data only.
3. Test PWA install, offline shell, update and CSV/PDF export on physical devices.
4. Test hosted sync and sign-out erasure with dummy data; production bundle
   deployment is verified, but hosted workflows are not.
5. Define safe cleanup/retention for setup receipts, write receipts and orphaned
   attachment objects; investigate pagination for larger ledgers.

## Recent validation

- Focused sync, automatic setup, logout and UI tests: 56 passed.
- Lint and production build pass; build reports the existing large-bundle warning.
- Full suite: 546 passed; the same 5 unrelated UI assertion failures remain in
  Cards, Equity SIP, Monthly Outflow and Insurance.
- Migration 009 is applied. Cloud-first changes were pushed in `f07c2d9`;
  production deployment was verified. Local **Erase** was pushed in `4c9e37e`
  and confirmed in the production bundle. Automatic first sync, Auto sync and
  sign-out erasure were pushed in `8ceb4a2` and confirmed in the production
  bundle. Hosted sync and sign-out workflows still need dummy-data testing. No
  ledger data was uploaded during this work.

See [README](./README.md), [authentication](./docs/authentication.md),
[cloud storage](./docs/cloud-storage.md), [deployment](./docs/deployment.md),
and [modification notes](./modififcations.md).
