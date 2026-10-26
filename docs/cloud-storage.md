# Cloud storage and sync

## Status

Migrations 001-009 are applied to the hosted project. The owner-deletion RPC and
Storage policy are present and their grants were verified. Cloud-first sync and
local Erase are live. Automatic first sync and Auto sync are implemented locally
but not deployed or tested against the hosted service yet.

Hosted smoke tests used synthetic records and a 124-byte PDF fixture. The
synthetic record is tombstoned; its write receipts and the PDF object remain.
No existing financial records were uploaded. Hosted end-to-end sync, concurrent
clients, cross-account privacy and two-device recovery still need testing.

## Data and access model

- `ledger_records` stores owner-scoped JSON records by owner, collection and ID.
  Deleted rows become tombstones; the server sets revisions and timestamps.
- Row Level Security and membership checks protect reads/writes. Admins have no
  financial-data override. RLS is not end-to-end encryption; the database
  operator retains privileged access.
- Conflict order is last server-accepted save, not device edit time. A delayed
  offline upload may replace a newer cloud value. A later live save can restore
  a tombstoned key.
- Loan files use a private Storage bucket and immutable paths:
  `<owner>/<loan>/<document>/<operation UUID>`. Upload a new version instead of
  overwriting bytes. Do not use public URLs or delete Storage rows directly.

## Migrations

| Migration | Purpose | Remote status |
| --- | --- | --- |
| 001-002 | Invitations and administrator actions | Applied |
| 003-005 | Private records, attachments and atomic write batches | Applied |
| 006-008 | Attachment metadata, cloud snapshots and safe first-sync setup | Applied |
| 009 | Owner-only server data and attachment deletion | Applied; hosted deletion flow not yet tested |

Use the migration files in `supabase/migrations/`. Because early migrations
were applied manually, inspect and reconcile migration history before using
`supabase db push`; never blindly rerun schema changes. Normal app operations
use authenticated RPC and Storage APIs, not manual SQL.

## First sync and regular sync

First sync keeps cloud data as the baseline and applies only queued local
additions, edits, attachment changes and deletions, in queue order. Unqueued
device-only records are not uploaded and remain on the device, including across
later cloud snapshot downloads. Backups are optional.

After login, the first cloud-first setup runs automatically. It downloads and
validates the cloud snapshot, applies queued local additions/edits/deletions,
and keeps unqueued device-only records on this browser. It freezes an operation
ID and local checkpoint, and locks editing until complete. If it fails after
staging, retry the same operation; never discard its ID or pending queue.

A successful first sync turns on Auto sync. The top **Auto sync** control can
turn it off; when off, use **Continue sync** to send pending work manually. If a
sync fails, continue the same sync after reconnecting. When Auto sync is on,
saved queue changes sync after a short delay, on app reopen/refocus, and after
reconnect. Background sync refreshes the open section without resetting the
screen.
Automatic runs wait while an edit dialog is open. An exact server receipt is
required before a queue item is acknowledged. Network, validation, account or
local-storage errors retain pending work and are shown in the app.

After sync, cloud records replace local copies. Marked device-only records are
preserved unless cloud now has that key. A local save during download cancels
replacement; local replacement is atomic and does not create queue echoes.
Web Locks serialize app sync/setup/review per account. Missing lock support or
another tab holding the lock fails explicitly.

## Limits and storage costs

- First-sync client limit: 1000 combined changes and 512 KiB compact desired
  JSON. Server setup accepts up to 1000 combined changes and 1 MiB normalized
  JSON; the batch API limit is 2 MiB.
- One attachment is at most 10 MiB. The cloud snapshot RPC limit is 16 MiB.
  Larger ledgers need a paginated migration; setup fails rather than partially
  applying.
- The local queue retains attachment bytes until acknowledgment and may increase
  browser storage use. Setup/write receipts and immutable file versions have no
  automatic expiry or garbage collection; failed attempts can leave orphaned
  objects.

## Owner deletion

An owner can type `DELETE` in Access to remove their server ledger rows and
write receipts. The app then deletes files only under that account's Storage
prefix. If file cleanup fails, the UI reports partial completion and allows
retry. Local browser data, sign-in, invitation and downloaded exports remain;
syncing local data later can upload records again. This action cannot delete
another user's data. The hosted deletion flow has not yet been tested; use a
dedicated test account with disposable records before relying on it.

**Erase** is a separate Access action for browser-local records, attachments,
pending saves and sync setup. It does not contact the server, affect cloud data
or sign-in, or remove downloaded exports. It is blocked while sync is running
or first-sync setup is unresolved. The user must type `ERASE`.

Explicit **Sign out** warns and then erases this account's browser-local ledger,
attachments, pending saves and sync setup before signing out, including records
that have never been uploaded. It does not delete cloud data or downloaded
exports; open form changes are also discarded. Canceling the warning keeps the
user signed in and preserves local data. Sign out is unavailable during sync or
an unresolved first-sync setup.

## Verification before rollout

Use dummy data only. Test authenticated membership, RLS isolation, attachment
upload/download/checksum, exact retry, stale snapshots, queue retention after
failure, linked deletes, account switching, two devices and mobile/PWA recovery.
Embedded PostgreSQL and browser fixtures do not verify hosted grants, Storage
limits or real-device behavior. Review receipt/file retention and add pagination
before exceeding current size limits.
