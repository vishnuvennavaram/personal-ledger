# Private cloud storage foundation

Private records, attachment APIs, a retry-safe queue and explicit manual sync
are implemented locally. The sync frontend is not deployed or enabled by
default. No existing records or attachments have been uploaded. A user-approved
hosted smoke test uploaded one 124-byte PDF fixture, which remains in private
Storage; see the hosted checks below. Migrations 001-005 were user-confirmed
applied; the authenticated Supabase CLI applied 006-008 after reconciling
history. Read the activation section below before enabling uploads; applying
schema alone never activates a device.

## Hosted API smoke checks (26 October 2026)

- The invited test account signed in successfully. Its authenticated snapshot
  matched the session owner and contained no rows before testing.
- A synthetic zero-value transaction was submitted through
  `apply_ledger_batch`; repeating the exact operation returned the same receipt.
  A separate operation tombstoned the test record. The account now has zero
  live records, one synthetic tombstone and two retained write receipts. The
  tombstone and receipts have no cleanup/expiry policy.
- A 124-byte PDF fixture was uploaded to a unique owner-scoped path and
  downloaded with identical bytes and SHA-256. A duplicate upload was rejected.
  An authenticated Storage DELETE request returned HTTP 200, but the object
  remained downloadable; treat it as retained, not deleted. The immutable
  object has no client cleanup path and consumes a small amount of bucket
  storage.
- These are direct API smoke checks, not end-to-end sync validation. The
  production build still does not include the sync UI. First-sync setup,
  complete-ledger replacement, sync-controller behavior, cross-account
  isolation, concurrent clients, lost-response recovery, two-device/mobile
  sync and PWA recovery remain unverified. No existing ledger data was touched.

## Decisions

- Every user, including the membership administrator, may access only their own
  financial records through the app/Data API. The project/database operator
  retains privileged database access; RLS is not end-to-end encryption.
- The user selected automatic last-write-wins instead of manual conflict
  resolution. Ordering means **last server-accepted write**, not device edit
  time: a change saved offline earlier but uploaded later may replace a more
  recently edited online version. Concurrent updates to the same row serialize
  through PostgreSQL and increment its revision.
- Deletions keep a tombstone rather than removing the row. A subsequent accepted
  live write can restore it under this policy. Future sync must deduplicate
  retries and avoid replaying acknowledged writes over newer versions.

## Schema

After the prior migrations, the administrator may apply
[the private-record migration](../supabase/migrations/202610260003_private_records.sql)
once in Supabase SQL Editor. Do not rerun prior migrations.

`public.ledger_records` stores versioned envelopes for the nine JSON-based
IndexedDB collections. The composite primary key includes owner UUID, collection
and local record ID, preserving per-account singleton IDs such as `primary`.
`data` retains each module's existing JSON shape; a live record must be an object
whose `id` matches the envelope. Deleted records have null data.

RLS requires both `auth.uid()` ownership and active verified Google membership.
Administrator membership gives no financial-data override. Anonymous clients
receive no privileges. Authenticated clients may select owned records, insert
allowed envelope columns and update only data/deletion state. They cannot
transfer ownership, change IDs/collections, set server revisions/timestamps or
physically delete records. A trigger assigns revisions and server write times.
The later retry-safe batch migration removes direct client insert/update grants
and routes all writes through the owner-scoped batch RPC described below.

The envelope checks do not validate every financial domain field or linked
record. Future sync must run the existing module validators before accepting
remote records into IndexedDB; linked writes must be atomic and server-validated
where needed. This table is not yet a complete financial API.

## Private attachment storage

[The attachment migration](../supabase/migrations/202610260004_private_attachments.sql)
creates a **private** `ledger-attachments` bucket. Run it once in Supabase SQL
Editor after the prior migrations; do not create a public bucket manually.
It contains no uploads and does not connect the app to Storage.

Allowed MIME types match the existing PDF/image validator, excluding SVG.
The configured per-file limit is 10 MiB (10,485,760 bytes). Supabase Storage's
upload service enforces bucket size/MIME settings, not these SQL policies.
Content validation, nonempty-file checks and safe downloads still belong in
the future client/server upload flow; a MIME declaration is not malware scanning.

Object paths are four UUID-shaped segments:
`<owner UUID>/<loan UUID>/<document UUID>/<version UUID>`. Paths contain no
original filenames. The policy helper checks the caller's verified active
membership and owner prefix, not a caller-supplied account ID. It exposes only
a caller-scoped boolean, including false for anonymous callers.
Authenticated owners can insert/read versions; membership administrators have
no override. Restrictive policies preserve the bucket boundary even if an
unrelated permissive policy exists. Other buckets' policies are left unchanged.

Versions cannot be overwritten, moved or deleted by clients. Updates to a file
will require a new version path. Physical cleanup must wait for a reviewed
metadata/tombstone protocol; privileged project operators can manage storage,
and no automatic cleanup exists yet. Use Storage APIs for future cleanup, never
delete `storage.objects` rows directly (that does not delete stored bytes).

Metadata/link validation and authenticated downloads/checksums are implemented
by the later migrations and client described below; hosted quota/MIME behavior
still needs verification. Avoid public URLs. Signed links, if introduced, remain usable
until expiry and are not immediately invalidated by membership revocation.
Revocation also cannot recall files already downloaded.

The attachment tests use a representative Storage schema in embedded PostgreSQL.
They verify owner isolation, anonymous/uninvited/revoked denial, immutable paths,
malformed-path rejection, bucket configuration and interaction with broad
policies. They do **not** test Supabase Storage's HTTP service, actual file
size/MIME rejection, signed links or hosted project grants. Those live tests
are required before enabling uploads.

## Retry-safe record batches

[The batch migration](../supabase/migrations/202610260005_retry_safe_batches.sql)
adds `public.apply_ledger_batch(operation_id uuid, changes jsonb)` and a private
receipt table. Apply it once after the private-record migration. It changes no
local data. The opt-in manual synchronization controller uses this RPC.
The user confirmed applying this migration in Supabase.

Each change has exactly `collection`, `record_id`, `data` and `deleted` keys;
these use the existing envelope constraints. The server derives ownership from
the verified active caller, not request data. A batch has 1-1000 unique record
keys, with at most 2 MiB of normalized PostgreSQL JSON text. Attachment bytes
are not accepted. These are transport bounds, not financial-module limits;
the future queue must split independent batches without splitting an atomic
linked operation and explicitly report operations too large to submit.

The RPC locks writes per account and commits all rows and the receipt in one
transaction. A validation failure rolls back all changes and the receipt.
The same operation UUID and identical JSON array return the original receipt
without touching rows, timestamps or revisions—even after later edits.
Reusing a UUID with different payloads (including reordered arrays) fails.
Different accounts may safely use the same UUID. Membership is checked before
receipt replay, so revocation denies retries as well as new saves.

The future outbox must persist the operation UUID and frozen payload, and retry
that exact pair until acknowledged. A newly generated UUID is a **new write**
under last-server-save-wins semantics and can replace a newer remote value.
Responses contain the operation UUID and sorted per-record collection, ID,
revision, server timestamp and deletion flag; they are original acknowledgments,
not a current remote snapshot. A separate download/reconciliation is required.

Direct authenticated writes to `ledger_records` are revoked by this migration.
Reads still use owner/membership RLS. RPC access is authenticated-only and its
security-definer body independently verifies membership and fixes the owner.
Receipts are inaccessible to clients, contain a copy of the submitted financial
JSON for exact replay validation, and currently have no expiry or cleanup.
They are not an exposed history/restore feature. Storage usage must be reviewed
against free-plan limits before rollout; do not prune receipts until the retry
lifetime and compaction protocol are specified.

Local PostgreSQL tests exercise atomic rollback, exact replay, replay after a
newer write, ownership, direct-write denial, revocation, tombstones, malformed
requests and batch-size boundaries. Multi-connection race/load tests and hosted
Data API tests are still required before rollout. Domain/link validation and
attachment metadata are implemented in the later stages described below.

## Durable local queue foundation

IndexedDB version 13 added `syncOutbox`; version 14 adds `syncControl` without
changing existing financial stores or frozen outbox payloads.
Upgrades leave existing records untouched and do not backfill upload operations.
An internal `createLocalWriteQueue().commit(changes)` helper validates records,
freezes their JSON payload and atomically commits financial writes plus a new
operation UUID/payload to the same account database. If any linked write fails,
both records and queue entry roll back. Auto-incremented local queue keys preserve
commit order independently of device clocks or random operation UUIDs.

Queued batches have at most 1000 unique keys and 1 MiB of compact JSON, reserving
space for PostgreSQL's normalized whitespace within the server's 2 MiB limit.
Oversized linked operations fail explicitly rather than being partially saved.
Repository integration retains the existing domain-specific linked-record checks;
the queue also runs existing backup/module validators but does not establish every
cross-record invariant for arbitrary input. Attachment bytes are not supported in
the JSON `changes` array; their separate local queue representation is below.

Repository writes now use a shared transaction wrapper. It captures before/after
snapshots of the participating stores **inside the same read/write transaction**
and queues only actual changes, including deletion markers. Linked records and
the outbox commit together or roll back together. Unchanged reads add nothing.
This avoids having separate queue logic that misses cascade/reconciliation
writes. It scans affected stores on each write; test large histories before
rollout and replace snapshots with explicit mutation tracking if required.

Integrated surfaces include transaction edits, cards/payments, P2P loans and
principal investments, SIP portfolio/contributions/fund removal/archiving,
home/personal loans and automatic expense reconciliation, chit postings and
closure/payout, insurance premiums and full backup restore. Existing local
stale-edit checks remain in effect; server last-save-wins does not remove them.
Queue persistence failure or post-write validation failure aborts the entire
local operation and reports an error through the existing repository/UI flow.
The shared backup/queue validators also handle archived SIP contributions and
the full home-loan expense date, matching the persisted record shapes.

Attachment additions and removals are captured in an optional `attachments`
array in the **same operation** as any related financial mutations.
Each entry retains `recordId`, `loanId`, and either the local document including
its Blob or null for deletion. Loan deletion captures attachment and investment
tombstones together. Pending file bytes survive removal from the live document
store and are not put in the JSON `changes` array. This is a local queue format,
not the final remote metadata protocol; an uploader must never send a financial
subset before its required attachments/metadata are handled.
Current document APIs create immutable IDs; replacement must continue using a
new document/version ID rather than mutating file bytes in place.

The 1000-change limit applies to financial and attachment changes combined.
The 1 MiB JSON limit applies to financial payloads; attachment bytes are kept as
Blobs and retain the existing 10 MiB per-file limit. Oversized operations,
including restores, fail atomically with an explicit error. They are not
silently split into partially applied linked saves. Until manual sync is
activated and acknowledges them, entries accumulate locally; bytes are retained
twice (live and pending), so storage use can increase. Storage exhaustion causes
an explicit failed save, never a success without its pending queue entry.

An internal upload/acknowledgment and full-snapshot reconciliation engine is now
implemented and tested, as described below. The opt-in manual controller now
connects it to the app UI, but it has not been run against the hosted project.
Complete first-sync review, both backup checks and final confirmation precede
activation on each device.
No old records are automatically backfilled; only new changes go into the
queue. Enabling uploads later still requires explicit consent, validated backups
and a reviewed baseline migration so unchanged parent records are not omitted.
Queue contents stay separate per account and are deliberately excluded from
portable financial backups: restoring a backup must not replay another device's
upload operation IDs.

Tests cover all integrated modules, automatic posting/archiving, attachment
retention/deletion cascades, restore idempotence, rejected oversized restores,
competing edits, quota failure rollback, reopening, frozen payloads,
deterministic order, account separation, version-12 data preservation and no
automatic upload backfill. Version 14 databases cannot be opened by older v12/v13 code; future
deployment/rollback must account for old tabs/builds rather than clearing data.

## Still required before sync

- Apply the metadata and consistent-snapshot migrations together after review.
- Never bypass the explicit complete-baseline setup controller and call the
  low-level engine directly on a populated pre-sync database.
- Wire and live-test the atomic batch RPC and Storage uploads with domain/link
  validation, membership denial and two-device/account-switch testing.
- Define orphaned-file cleanup and receipt retention without discarding pending
  retries or removing bytes referenced by existing metadata.
- Pagination/larger-ledger setup beyond current explicit size limits.
- Live Data API isolation tests in the actual Supabase project. Local PostgreSQL
  tests cover RLS, administrator isolation, revocation, column grants, server
  revisions and tombstones; they do not exercise PostgREST configuration.

No cloud deployment, paid services or frontend changes are required to test this
schema locally. Continue treating local backups as necessary.

## Attachment metadata and sync engine (local implementation)

Two additional migrations are prepared, **not applied remotely**:

1. [Attachment metadata](../supabase/migrations/202610260006_attachment_metadata.sql)
   allows `loanDocuments` envelopes in the existing batch protocol. A live
   document contains `id`, `loanId`, original `name`, `createdAt`, `objectPath`,
   `mimeType`, `size` and SHA-256 `sha256`. A deferred constraint trigger checks
   metadata shape, caller-owned version path, existing private object and live
   loan after all batch writes. Loan deletion must include its document
   tombstones. File existence is checked in PostgreSQL; declared size/hash are
   validated against downloaded bytes by the client, not recomputed by SQL.
2. [Cloud snapshot](../supabase/migrations/202610260007_cloud_snapshot.sql)
   exposes authenticated `get_ledger_snapshot()` with no owner argument. It
   requires verified membership and shares the per-account batch lock to return
   a consistent full snapshot, including tombstones. Snapshots above 16 MiB fail
   explicitly; a stable paginated snapshot protocol is required beyond that
   bound. This is not scalable unbounded pagination.

The TypeScript transport uses the Supabase **Storage and RPC APIs**. A sync run
pins one access token, preventing an SDK account switch from retargeting queued
data. Expired/revoked tokens fail visibly; a future controller must verify the
token belongs to the active account before creating a transport and serialize
runs across tabs.

Uploads use `<owner>/<loan>/<document>/<operation UUID>` as an immutable path.
Files upload first; the financial and document envelopes then commit as one
retry-safe batch. A duplicate object is accepted only after authenticated
download and a matching size/checksum; bytes are never overwritten. Failed
metadata saves may leave unreferenced objects; no garbage collector exists yet.

Only an exact receipt (operation ID, complete unique record keys, deletion state,
positive safe revisions and valid timestamps) permits local acknowledgment.
Acknowledgment compares the frozen queue payload and attachment bytes before
deleting that entry. Network, receipt, account-lock or local-storage failures
retain pending operations. Saves appended during a run remain for the next run.
No queue entry is removed merely because an HTTP request returned successfully.

Downloads validate snapshot ownership/envelopes, fetch private attachments and
verify checksums/size before constructing a proposed local state. The local
store validates domain fields and module links before replacing anything.
Replacement is atomic, does not enqueue echoes, and requires an empty outbox
and an unchanged local checkpoint. A save during download cancels replacement;
quota failures roll back clears and inserts together. Document checkpoint
comparison uses immutable document IDs/metadata and Blob size/type, relying on
the repository's no-in-place-file-replacement rule.

`synchronizeAccount` is the internal upload/download engine.
It uploads the frozen queue, checkpoints local state, downloads the consistent
snapshot and replaces local state. Baseline/consent safeguards must precede its
first invocation; otherwise unchanged local records absent from the queue
would not be uploaded. The manual controller below enforces this setup and
provides visible status. There is no automatic background activity, hosted
verification, cleanup or new deployment.

Tests exercise local two-database record/file transfer, deletion propagation,
exact retries after network/acknowledgment failures, malformed receipts,
token-pinned requests, account guards, duplicate upload verification, checksum
rejection, pending-save protection, invalid/orphaned data and atomic replacement
failure. SQL tests cover metadata dependency rollback, path validation,
attachment tombstones and owner-scoped snapshots. They do not replace hosted
Storage/PostgREST concurrency and grant tests.

## Local-only first-sync preparation

The account panel includes **Prepare cloud sync**. Opening it reads only the
current account's local IndexedDB and shows financial-record, attachment-byte
and pending-operation counts. It makes no Storage/RPC requests and never starts
the internal synchronization engine. Refreshing the status invalidates the
displayed backup verification.

After downloading a full JSON backup using Backup & Restore, select that file
to verify it. `createSyncSetupRepository().review(input)` validates the backup
format and complete local domain/link consistency, then compares every store,
ID, field and attachment byte. Missing/extra/changed records or different file
bytes fail explicitly. Blob reads happen outside IndexedDB transactions; a
second account/state/queue check rejects intervening saves. Verification does
not restore the backup, create a baseline operation, clear the queue or alter
its frozen IDs/payloads. The returned review includes all local records, even
unchanged pre-sync records absent from the outbox.

The user selected an explicit choice of which **complete ledger** replaces the
other if both local and cloud data exist. The panel previews both directions
without a default selection. Local wins would remove cloud-only records; cloud
wins would remove local-only records and discard pending local saves only after
a future explicit confirmation. Neither choice is persisted as consent.
The cloud side is not inspected or backed up by this local-only panel.

This local-only preview remains informational, not a durable checkpoint or
permission to upload. The separate **Cloud synchronization** controls below
perform activation. Checking backup bytes on this device is not a recovery test
on another device.

## Atomic first-sync activation and manual controls

[Migration 008](../supabase/migrations/202610260008_conditional_setup.sql)
adds `initialize_ledger(operation_id, expected, desired)` and private setup
receipts. The caller must be an active member; administrator status gives no
financial override. The same per-account advisory transaction lock serializes
normal batches, snapshot reads, setup and safe cancellation.

`expected` is the exact reviewed owner snapshot, including revisions,
timestamps and tombstones. The server compares it under the lock immediately
before replacement; any intervening cloud write rejects setup without changing
records. With a live `desired` array, missing live cloud keys become tombstones
and all desired records plus tombstones commit through the existing atomic
batch protocol. Deferred attachment constraints still run at commit. SQL-null
`desired` instead acknowledges cloud adoption without changing any cloud row.
Complete replacement is limited to 1000 combined changes and 1 MiB normalized
desired JSON (the existing combined batch limit is 2 MiB). Client preflight is
more conservative: 512 KiB compact desired JSON, 1000 saves plus removals.
Oversized requests fail explicitly without partial replacement.

The operation UUID, exact expected snapshot and desired payload are persisted
in private receipts. Exact retries return the original acknowledgment **before**
checking current state; they do not overwrite saves accepted after the first
commit. Changed payload/UUID collisions fail. Ordinary batches cannot reuse a
setup UUID, including setup-only/cloud-adoption IDs. The renamed batch
implementation is not callable by authenticated clients.

The UI only reads local status at startup. **Review both ledgers for first
sync** explicitly downloads one consistent cloud snapshot and private files,
validates domain links and checks file hashes/sizes. It shows both record counts
and provides full portable backups of both reviewed ledgers. Users must reselect
both backup files; every record and attachment byte must match. Neither source
is preselected, even for empty ledgers. Final confirmation names the chosen
complete ledger and warns that unsaved forms close and the other ledger is
replaced. No automatic merge or transfer occurs merely on login/reconnect.

Before any setup upload, IndexedDB `syncControl` durably stores the frozen
operation, desired metadata (including hashes/immutable version paths), selected
records with Blobs, expected snapshot and local records/outbox checkpoint.
Staging rechecks the complete local state atomically. Repository writes and
reconcilers then fail explicitly until setup finishes; pending bytes and
operation IDs remain intact. Uploads precede metadata commit. After an exact
server acknowledgment, local replacement, chosen outbox disposition and
activation state commit in one IndexedDB transaction. Any failure rolls back
local clears/inserts and preserves the staged operation for exact retry,
including after page reload or a lost server response.

If review is stale or setup cannot proceed, **Cancel only if server confirms no
commit** calls `cancel_ledger_initialization(operation_id)`. Under the same lock,
it refuses cancellation of a committed setup, otherwise persists a cancellation
receipt preventing any late attempt from committing. Only that acknowledgment
permits clearing the local setup lock. Local records/outbox are never changed by
cancellation. Retrying an already committed setup is the only safe completion
path; there is no force-clear button.

Activation starts **paused**. **Resume manual sync** only changes the local
pause flag; **Sync now / Retry** runs uploads, acknowledgments, validated download
and guarded local replacement. Pending counts, last successful sync and errors
are visible. **Pause sync** stops subsequent work, including acknowledgment and
local replacement checks. A request already accepted by the server cannot be
undone; its queue entry remains retry-safe if pause interrupts acknowledgment.
Persisted pause flags are read during runs, including across tabs.
The last success updates only after the complete run; errors do not masquerade
as success.

Web Locks serialize app sync/setup/review across tabs per account; absent lock
support or a held lock produces an explicit error instead of a racy fallback.
Other tabs may still edit normally during ordinary sync: checkpoint/outbox
checks reject replacement if a new save arrives. Users confirm closure of
unsaved forms before the current ledger unmounts for sync, and it remounts after
completion. Other tabs should refresh their displayed ledger before editing;
existing optimistic-conflict checks remain in force. Fresh auth verification
checks the token owner; each run pins that token and checks the active account
scope throughout. There is no automatic/background scheduling.

Setup receipts retain expected snapshots and desired JSON indefinitely, in
addition to normal write receipts and immutable file versions. Failed/canceled
uploads can leave orphaned versions. Review free-tier storage growth before
rollout; no automatic garbage collection or retention policy is implemented.
Local fixtures/embedded PostgreSQL test atomic replacement, stale reviews,
exact retries after later saves, owner/membership denial, cancellation,
cross-tab lock refusal, backup guards, setup edit locks, v13-to-v14 preservation,
pause/retry and local persistence failure. Hosted batch retry and basic Storage
upload/download were smoke-tested as described above; hosted concurrency,
full client sync, mobile/Web Locks compatibility and phone-to-desktop recovery
remain unverified.

## Applying schema changes

SQL migrations establish database objects and privileges once; normal operation
uses authenticated APIs, not manual SQL. Pending migrations can be applied in
one reviewed group through an authenticated Supabase migration workflow, instead
of repeatedly copying each script. Set up CLI/project authentication locally
before using that workflow; never place database/admin credentials in Vite
variables, source code or chat. Do not blindly run `db push` against this project:
earlier migrations were applied manually, so migration history must first be
inspected and reconciled to avoid rerunning existing schema creation.
