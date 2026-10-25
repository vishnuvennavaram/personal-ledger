# Personal Ledger

A mobile-first income and expense ledger built with React, TypeScript, Vite,
and IndexedDB (using `idb`). Milestone 1 is local-only: no authentication,
cloud service, synchronization, deployment, or installable PWA yet.

## Run locally

Use Node.js 24 LTS and npm (initial development: Node 24.14.1, npm 11.11.0).

```sh
cd /Users/vishnuvennavaram/Automation/personal-ledger
npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open <http://127.0.0.1:5173>. Keep using the same address, port, and browser:
IndexedDB belongs to an origin. `localhost` and `127.0.0.1` have separate data.
Changing the port also opens a different local ledger.

```sh
npm test
npm run lint
npm run build
npm run preview -- --host 127.0.0.1 --port 5173 --strictPort
```

Stop the development server with Ctrl+C before starting preview on the same port.
Tests use a simulated IndexedDB, not your browser's real records.

## Milestone 1 behavior

- Add, edit, and permanently delete income and expenses. Deletion requires
  confirmation. The app starts empty; no sample data is inserted.
- Required description (up to 200 characters), category (up to 50 characters),
  valid calendar date (years 1000-9999), and positive rupee amount with at most
  two decimal places. Categories are suggested but can also be typed.
- Amounts are persisted as safe integer paise. Decimal input is parsed exactly,
  not multiplied as a floating-point number. Totals use `bigint`, so summing
  many valid amounts cannot silently overflow. Output uses Indian rupee grouping.
- Current balance includes **all** recorded dates, including future entries.
  Monthly income and expenses use the independently selected summary month.
  History filters do not affect summary totals.
- History starts in the current local calendar month; use **Show all** for all
  dates. Order is transaction date descending, then creation timestamp descending.
- Writes commit to IndexedDB before the app confirms success. Failures are shown;
  failed saves retain the form. There is no in-memory-only fallback.
- Edits preserve UUID and creation time; modification timestamps advance.
  Stale edits/deletes from another tab are rejected, not silently overwritten.
  Use **Reload ledger** to see changes from another tab. Prefer one tab at a time.
- Saves work without a network while the app is already loaded. Reopening or
  refreshing offline is **not supported** until the PWA milestone.

## Manual verification

Use test records only until cloud authentication and backup are complete.

1. Open the local address in a normal (not private) browser window.
2. Add an income of `10000.00` with category `Salary`, dated today.
3. Add an expense of `125.50` with category `Food & groceries`, dated today.
4. Expect balance `9,874.50`, monthly income `10,000.00`, and monthly
   expenses `125.50`, all formatted in rupees.
5. Refresh, then close and reopen the tab at the same address. Both records
   should remain. Restart the browser and check again.
6. Edit the expense to `100.01`. Expect balance `9,899.99`.
7. Try month/category/type filters, **Show all**, and **Summary month**.
   Filtering history must not change the overview totals.
8. Delete a test record: cancel once, then confirm. Refresh and verify deletion.
9. Try `0`, negative amounts, three decimal places, and blank descriptions.
   Expect visible errors and no saved record.
10. With the page loaded, disconnect the network and add a test record.
    Reconnect and refresh; the record should remain. There is no cloud sync.
11. Open another tab, edit the same record, and try saving a stale edit in the
    first tab. Expect a conflict message. Cancel and reload to obtain fresh data.

### iPhone Safari

Physical-device verification is still required; desktop browser tests are not
a substitute. In a terminal in this project folder, start a second server on
your trusted home network. Port 5174 avoids conflicting with the local server:

```sh
npm run dev -- --host 0.0.0.0 --port 5174 --strictPort
```

Find your Mac's local IP address in System Settings > Wi-Fi > Details > TCP/IP.
On the iPhone (same Wi-Fi), visit `http://YOUR_MAC_IP:5174`. Allow incoming
connections for Node if macOS asks. Use only test data: this is an unencrypted
development server exposed to your local network, not a private deployment.
Do not expose it to the internet. Press Ctrl+C when finished.

The iPhone has its own local ledger. Desktop records will not appear there:
cross-device synchronization is not implemented.

Transaction IDs use `crypto.randomUUID`, or cryptographic `getRandomValues`
when `randomUUID` is unavailable on an HTTP LAN origin. No insecure random ID
fallback is used. HTTPS and Home Screen installation belong to Milestone 4.

## Data safety and privacy

Records live in this browser's `personal-ledger` IndexedDB database. They are not
sent to a server. Anyone with access to the browser profile can view them.
Browser storage is not encrypted by this app and is **not a backup**.

Clearing site data, private browsing, browser storage eviction, loss of the
device, or a change of origin can make records unavailable. Do not clear site
data to troubleshoot an error. There is no automatic recovery, CSV export,
or restore tool yet. Export and a tested backup/restore strategy are planned
for Milestone 5; do not use this as your sole permanent financial record.

Local deletions are permanent in Milestone 1. Tombstones and a durable pending
queue must be introduced with cloud synchronization before syncing real data.
There is no user ID yet; authentication and ownership migrations belong to
Milestone 2. Existing local records will need an explicit ownership/import
decision rather than being silently uploaded.

## Project structure

- `src/App.tsx`: dashboard, dialogs, loading/error states.
- `src/features/transactions/`: entry form and history/filters.
- `src/types/transaction.ts`: shared transaction types.
- `src/lib/money.ts`: exact paise parsing and rupee formatting.
- `src/lib/ledger.ts`: validation, calendar dates, filters and totals.
- `src/lib/db.ts`: versioned IndexedDB schema and atomic writes.
- `src/**/*.test.ts(x)`: domain, persistence and UI tests.

## Verified at the Milestone 1 checkpoint

- `npm test`: 78 passing tests across four files.
- `npm run lint`: passes with no warnings.
- `npm run build`: passes, including strict TypeScript checks.
- `TZ=Pacific/Apia npm test -- src/lib/ledger.test.ts`: 29 passing date/domain
  tests, including a calendar day skipped by that local timezone.
- Integrated Chromium browser: add, edit, filter, cancel/confirm deletion,
  refresh persistence, opening a fresh tab, and offline save followed by online
  reload. All browser-check records were removed afterward.
- Layout checks: no horizontal overflow at 320, 390, 768, and 1280px.

Not yet verified: physical iPhone Safari, full browser-process restart, storage
eviction, and real-device storage quota exhaustion. Aborted writes and storage
errors are covered by automated tests, not a claim of physical-device recovery.

## Next milestones (not implemented)

2. Supabase Auth, SQL migrations, owner-only RLS and access-control tests.
   Creating the cloud project requires approval.
3. Durable queue, retry-safe sync, tombstones and detectable conflicts.
4. PWA metadata/service worker, one hosting provider, HTTPS, iPhone installation.
5. CSV export, backup/restore procedures and recovery testing.

Do not claim iOS background sync, cloud durability, or authentication until
those milestones have been implemented and verified.
