# Project handoff

Updated: 27 October 2026.

## Goals and guardrails

- Local-first ledger for invited users; keep each account's cloud data private.
- Use Cloudflare Pages, Supabase Auth/PostgreSQL and private Storage.
- Preserve offline writes and retry-safe manual sync.
- Do not publish the repository, incur costs, provision services or upload
  existing ledger data without explicit approval.
- WhatsApp entry is deferred until sync safety and recovery are verified.

## Current status

| Area | Status |
| --- | --- |
| Hosting and login | Cloudflare Pages login build is live; approved login and uninvited denial were confirmed. |
| Admin UI | Invitation approval/revocation is pushed; production deployment is being verified. |
| Sync | Cloud-first setup and manual sync are pushed; no automatic uploads. |
| Data deletion | Migration 009 is applied and RPC/policy verified. Local **Erase** is live in Access; server deletion still needs a disposable-account test. |
| Data safety | Browser data remains local unless the owner explicitly syncs it. |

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
- Setup starts paused. The user resumes and starts sync manually. Never discard
  pending operations without a validated server acknowledgment.
- IndexedDB is v15. Older app versions cannot open it; preserve browser data and
  close old tabs during upgrades.

## Next steps

1. Test owner-only server deletion with a dedicated account and disposable
   records/files; do not test against real financial data.
2. Complete authenticated hosted sync, cross-account isolation, concurrent
   client, failure/retry and two-device recovery tests using dummy data only.
3. Test PWA install, offline shell, update and CSV/PDF export on physical devices.
4. Verify the Pages production deployment and smoke-test admin/sync UI with
   dummy data; no hosted sync or deletion workflow test has been run.
5. Define safe cleanup/retention for setup receipts, write receipts and orphaned
   attachment objects; investigate pagination for larger ledgers.

## Recent validation

- Focused sync/database tests: 48 passed.
- Lint and production build pass; build reports the existing large-bundle warning.
- Full suite: 537 passed; 5 unrelated UI assertion failures remain in Cards,
  Equity SIP, Monthly Outflow and Insurance.
- Migration 009 is applied. Cloud-first changes were pushed in `f07c2d9`;
  production deployment was verified. Local **Erase** was pushed in `4c9e37e`
  and confirmed in the production bundle. No ledger data was uploaded.

See [README](./README.md), [authentication](./docs/authentication.md),
[cloud storage](./docs/cloud-storage.md), [deployment](./docs/deployment.md),
and [modification notes](./modififcations.md).
