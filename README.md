# Personal Ledger

A mobile-friendly, local-first financial tracker built with React, TypeScript,
Vite, IndexedDB and PWA app-shell caching. Google sign-in is invite-only.
First cloud sync starts automatically after login; Auto sync can be turned off.

## Features

| Area            | What it tracks                                                 |
| --------------- | -------------------------------------------------------------- |
| Monthly Outlook | Monthly outflow, unpaid items, insurance reminders and trends  |
| SIP             | Portfolio, fund plans, contributions and estimates             |
| Credit Cards    | Statement-month payments and linked expenses                   |
| Chits           | Scheduled payments, investments and payout/closure             |
| Loans / P2P     | Home and personal loans, repayments, projections and documents |
| Insurance       | Policies, renewal dates and premium payments                   |
| Transactions    | Income, expenses, linked records and CSV                       |
| Admin           | Server-checked invitation approval/revocation                  |

## Important behavior

- Chit payments are recorded only when explicitly confirmed. Elapsed loan EMIs
  are estimates, not bank-confirmed payments.
- P2P loans can include additional principal advances for the same person. Each
  advance keeps its own date and earns interest from that date at the loan's
  shared rate; the loan list shows combined principal and details show each
  advance separately.
- Record linked payments in their owning section to avoid duplicates. Deleting
  an Insurance or Chit fund transaction reverses that payment in its section;
  other linked transactions are managed in their owning section.
- Insurance payments can be recorded from the renewal month onward, including
  overdue renewals. Previously recorded early payments remain available.
- Update the app on all devices before syncing chit reversals; older builds do
  not understand individually reversed installments.
- SIP projections are estimates, not live market prices or actual XIRR.
- The Backup control opens export options. CSV and print-to-PDF reports are
  unencrypted and not restorable; loan attachment contents are not included.
- An account owner can delete their server records, sync receipts and
  attachments from Access. Migration 009 is applied and the owner-only deletion
  flow has been tested with disposable data. This does not delete local browser
  data, the account or downloaded exports, and cannot delete another person's
  data.
- **Erase** in Access removes this account's records, attachments, pending saves
  and sync setup from this browser only. It does not affect cloud data, sign-in
  or downloaded exports. Type `ERASE` to confirm; this cannot be undone.
- Saves remain local and enter a durable pending queue. First sync keeps cloud
  data, then applies queued additions, edits and deletions. Other device-only
  records stay on that device. First sync prepares automatically after login.
- Auto sync turns on after first sync and uploads saved changes when online,
  after reconnect, or when reopening the app. Turn it off with the top **Auto
  sync** control; use **Continue sync** to send pending saves manually. If a
  sync fails, continue the same sync after reconnecting; pending saves stay
  local until the server confirms them. Background sync refreshes the open
  section without resetting the screen.
- **Sign out** warns, then erases this account's local records, attachments,
  pending saves and sync setup before signing out, including records that have
  never been uploaded. Unsaved forms are discarded. Cloud data and downloaded
  exports remain unchanged. Cancel the warning to keep local data and stay in.

## Run locally

Use Node.js 24 and npm:

```sh
npm ci
cp .env.example .env.local
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local`.
See [authentication](./docs/authentication.md). `localhost` and `127.0.0.1`
use separate browser data.

For an internal, non-authenticated server, set `VITE_AUTH_MODE=local`.
Local mode opens the normal ledger UI without sign-in, cloud sync or admin
controls. Keep this mode off for public deployments.

## Validate

```sh
npm test
npm run lint
npm run build
```

## Data safety

- Until sync is activated, data exists only in this browser profile. Clearing
  site data, storage eviction or losing the device can lose records.
- A fresh page load needs online sign-in and invitation verification. An
  already-open verified ledger can still be used offline.
- Hosting does not transfer existing browser data. Changing the site address
  or port creates a separate local ledger.
- Exports are unencrypted. Store them securely; do not share another person's
  records.
- Close older tabs before opening a v15 database. Older builds cannot open it.
  Never clear browser storage to work around an upgrade issue.

See [deployment](./docs/deployment.md), [cloud storage and sync](./docs/cloud-storage.md),
and [authentication](./docs/authentication.md) for operational details.
