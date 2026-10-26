# Personal Ledger

A mobile-friendly, local-first financial tracker built with React, TypeScript,
Vite and IndexedDB. Installable as a PWA on supported browsers, with offline
app-shell caching. Invite-only Google login uses Supabase; records remain local
per account. Optional manual cloud sync is implemented locally and off by
default; end-to-end hosted verification remains required before rollout. No
automatic upload occurs.

## Sections

| Section | Features |
| --- | --- |
| Monthly Outlook | Selected-month outflow, separate expenses/investments, unpaid highlights, 60-day insurance reminders and monthly stacked-bar Trends |
| SIP | Fund-wise plans, contributions, portfolio valuation and growth estimates |
| CC | Monthly card payments, averages, history and linked expenses |
| Chits | Installment schedules, assumed-paid investments and payout/closure tracking |
| Loans | One home loan and one personal loan, EMI schedules, part payments and rate resets |
| P2P | Lending/borrowing, interest, repayments, projections, statements and local attachments |
| Insurance | Annual policies with policy numbers, renewal dates and premium payments |
| Transactions | Additional income/expenses, linked records, date/type/category filters and CSV export |
| Admin | Server-checked invite/revoke access; cross-account hard reset is unavailable |

## Key behaviour

- Outlook uses past actuals, current actuals plus remaining expectations, and
  future projections. Trends combines amber expenses and blue investments.
- Monthly Outlook is the default page. Insurance renewals due within 60 days
  appear there instead of in a separate insurance reminder panel.
- Elapsed loan EMIs and chit installments are assumed paid, not bank-confirmed.
- Manage linked transactions in their owning section to avoid duplicate entries.
- A fund’s SIP can be skipped for the current month; it no longer counts as
  pending for that month, while future monthly plans remain unchanged.
- New amount inputs accept Indian or international comma grouping and round
  decimal entry to the nearest whole rupee. SIP plans and card payments allow
  zero and are capped at ₹5 lakh.
- The account bar groups Access, Sync, Refresh and Sign out controls. Refresh
  asks before discarding open forms; the Loans section has compact HL/PL/Refresh
  controls.
- Backup & Restore is a compact disclosure above the section tabs. Refresh
  resets filters/selections; open editors are protected behind confirmation.
- Admin invitation approval/revocation uses server-authorized operations.
  The role check prevents ordinary members from managing invitations.
  Cross-account hard reset is intentionally unavailable until a secure
  server-side deletion operation exists.
- New saves/deletions also record pending local operations atomically, including
  linked records and attachment changes. Unsent saves remain local until an
  explicitly activated manual sync acknowledges them.
- **Prepare cloud sync** reads the authenticated cloud snapshot and shows local,
  cloud and pending-save counts. It does not upload or replace records. Download
  and reselect both full backups, choose which complete ledger to keep, then
  confirm before setup changes either copy.
- **Cloud synchronization** reviews both complete ledgers. Download and reselect
  both full backups, explicitly choose which ledger to keep, then confirm
  replacement. Setup keeps every chosen record/file, tombstones removed cloud
  records, and retries the same durable operation ID after errors. There is no
  automatic merge. Setup locks edits until completion or server-confirmed safe
  cancellation. Empty devices can explicitly adopt the complete cloud ledger.
- After setup, select **Resume manual sync**, then **Sync now / Retry**.
  Pending counts, last success, errors and **Pause sync** remain visible.
  Synchronizing closes unsaved forms only after confirmation and reloads the
  ledger after replacement. Background uploads are not enabled.
- CSV downloads and Print / Save as PDF require confirmation.
- Savings/income trends and assets/net-worth tracking are out of scope.

## Run locally

Use Node.js 24 LTS and npm.

```sh
npm ci
cp .env.example .env.local
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open <http://127.0.0.1:5173>. Keep the same browser, address and port:
`localhost` and `127.0.0.1` have separate data.
Set the two public Supabase values in `.env.local` before starting Vite.
See [Authentication setup](./docs/authentication.md) for the Google provider,
SQL invitation check and build configuration. Missing configuration locks access.
Install/app-shell caching is enabled in production builds and on secure origins
(including localhost). Opening the account ledger after a reload now requires
online verification; offline startup shows the shell, not financial records.
An already-open verified ledger can still make local changes offline.

## Validate

```sh
npm test
npm run lint
npm run build
```

## Data safety

Until sync is explicitly activated, records and attachments exist only in this
browser profile. Clearing site
data, private browsing, storage eviction or losing the device can lose records.
Anyone with access to the browser profile may access them.
Account namespaces separate ordinary app access, not encryption or protection
from the browser-profile owner. Login alone does not synchronize phone/desktop
data; manual sync requires the full setup above on each device.
Switching accounts requires a reload to discard pending work from the old account.
The installed app and offline cache remain tied to this browser origin; changing
the address or port creates a separate local ledger.

Use **Backup & Restore** to download a full JSON backup, including linked
records and loan attachments. Restore merges records: identical duplicates are
skipped, conflicting IDs stop the restore, and existing records are never
replaced or deleted. Keep backups somewhere separate from this device.
Backup files are unencrypted; store them securely. CSV exports still cannot
restore the app. Moving to a hosted address will not automatically transfer
existing browser data.
Backups are not account-bound: confirm the displayed account and backup owner
before restoring into the current account.
Pending operations are excluded from portable backups. Queue storage failures
abort the save rather than losing pending changes. A single linked save/restore
is limited to 1000 changed records/attachments and 1 MiB of financial JSON;
larger operations fail without partial changes. Pending attachments use extra
local storage until acknowledged; immutable cloud file versions and server
receipts currently have no cleanup policy.

First-sync replacement is limited to 1000 combined live saves and removed
cloud keys, plus 512 KiB of compact live-record/attachment-metadata JSON.
Oversized ledgers fail explicitly before staging or uploading; they require a
larger-ledger migration, never a partial replacement. Each attachment is at most
10 MiB. Web Locks support and HTTPS (or localhost) are required for safe
cross-tab synchronization. Close older ledger tabs before upgrading to the
IndexedDB v14 build; older builds cannot open the upgraded database. Never clear
storage to resolve version/upgrade errors.

## Next work

See [Deployment guide](./docs/deployment.md) for Cloudflare Pages build settings,
approval requirements, root-path assumptions and update checks.
See [PROJECT-HANDOFF.md](./PROJECT-HANDOFF.md) for the pending tasks.
The login build is live at <https://personal-ledger-883.pages.dev>; the production
sign-in screen is verified. Invitation SQL and Pages public build variables are
user-confirmed. Verify successful Google login and account isolation before
inviting users. Manual sync/admin changes are local only and have not been
deployed. Migrations 001-008 are present in the hosted database; anonymous
access-denial probes pass. Perform authenticated dummy-only Storage/API and
two-device tests before deployment.
