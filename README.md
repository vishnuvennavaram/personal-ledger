# Personal Ledger

A mobile-first income and expense ledger built with React, TypeScript, Vite,
and IndexedDB (using `idb`). Milestone 1 is local-only: no authentication,
cloud service, synchronization, deployment, or installable PWA yet.

## Customized Lending & Borrowing

Choose **Lending & Borrowing** at the top of the app. General transactions are
kept as a separate section; existing records are not converted, erased, or
automatically copied into loans.

- Track original loans you give or take, named by person/loan and optionally
  grouped by platform. Blank platform/group defaults to `Personal`.
- Enter original principal and all previous repayments. Each repayment needs
  just its date and total; the app calculates interest and principal allocation.
- Loan amounts, repayments, and agreed commitments accept **whole rupees only**.
  Stored values remain integer paise, compatible with the existing ledger.
  Rates accept up to two decimal places, including zero, from 0 to 1000% annually.
- View outstanding principal, unpaid interest, principal repaid, actual interest
  received/paid, and the estimated amount needed to close on a selected date.
- Edit loan terms and payment history. Changes replay and validate all payments;
  an edit that would make a later payment excessive is rejected. Confirmed
  deletion removes a loan with its history, or an individual payment/commitment.
- Overpayments are rejected, not silently credited or lost. Future payments
  must be commitments, not actual records. Same-day repayments follow entry order.
- Summary cards and group totals separate assets (money lent) from liabilities
  (money borrowed). Filters affect all lending figures, the selected loan, and
  its monthly chart. Actual repayments after the calculation date are excluded.

### Agreed interest convention

1. Simple interest accrues on unpaid principal only. Unpaid interest never
   generates more interest.
2. A complete loan-anniversary month earns annual rate / 12. A loan starting
   on 31 January has anniversaries at February's month-end, then 31 March,
   then 30 April; it does not permanently drift to the 28th.
3. Within each anniversary month, elapsed days / **30** is used for partial
   periods, capped at 30/30. A short month's remaining monthly interest is
   added on its anniversary. A 31-day period cannot earn more than one month.
   Before whole-rupee rounding, twelve full anniversary months earn exactly
   the simple annual rate; monthly rounding can cause a small annual difference.
4. Interest up to a repayment date is accrued first. That payment clears interest
   before reducing principal. Reduced principal applies from the payment date.
   On an anniversary, completed-month interest is added before that day's payment.
5. Monthly interest is rounded to the nearest rupee, with half a rupee rounded
   up. A partial-period closing estimate is also rounded. Within a month,
   the app tracks exact rational accrual and posts the difference in cumulative
   rounded interest at each payment; it does not round each day or each payment
   interval independently. Calculations use `bigint`, not floating-point money.

Example: lend `50000` on 10 January 2026 at `12` percent annually:

- Amount to close on 25 January: **50,250**.
- Amount to close on 10 February before any payment: **50,500**.
- Receive `10000` on 10 February: **500 interest**, **9,500 principal**,
  **40,500 principal outstanding**.
- With no further payment, closing on 10 March: **40,905**.
- Alternatively, receive `10250` on 25 January: **250 interest**, **10,000
  principal**. On 10 February, remaining principal is **40,000**, plus **200**
  unpaid interest for the rest of that anniversary month.

### Commitments, overdue amounts, and projection chart

Add one commitment for a final payoff or multiple installment commitments.
Each has an agreed date and total amount. The form previews a closing estimate
for that date, assuming no additional payments; **Use closing amount** copies
the estimate into the editable agreed amount.

Actual repayments satisfy commitments earliest-date first, including early
payments. A partially satisfied commitment shows only its unpaid amount.
It becomes overdue the day **after** its agreed date. A loan with no agreed
dates is never automatically marked overdue. Fully closed loans have no pending
commitments, even if a previous estimate was higher than the actual payoff.

The chart/table separates actual repayment receipts and payments from future
unfulfilled commitments, with actual interest received/paid broken out by month.
Overdue commitments are listed in the loan detail, not silently moved to a
future projection month. The chart covers months with records; it does not
invent amounts or fill a no-payment forecast with hypothetical repayments.

**Limitations:** This is a simplified, user-agreed interest model, not a lender's
statement or tax calculation. Planned commitments do not automatically change
after term edits or partial payments (other than subtracting actual payments);
review agreed amounts when plans change. Fees, penalties, write-offs, taxes,
compounding, and percentage-based investment returns are not modeled.
The chart is repayment cash flow, not total account cash flow: original loan
disbursements are not included. Principal received back is not earnings;
borrowed principal is not income. Loans are not automatically posted to General
transactions, so its balance is **not** consolidated net worth.

Credit card payments, Equity SIP, and a combined monthly savings/trend dashboard
remain planned; they are not implemented by this lending increment.

### Manually verify lending

1. Use a test loan with the numbers above; record the February payment.
2. Set **Calculate as of** to 10 March 2026. Check principal `40,500`,
   interest `405`, amount to close `40,905`, and interest received `500`.
3. Add an agreed amount `12000` due 20 February. The February payment satisfies
   `10000`, leaving `2000` overdue on 10 March.
4. Add an agreed amount due in a future month. Check that it appears as expected
   cash flow, separately from the February actual receipt and actual interest.
5. Refresh, select Lending & Borrowing again, and reset the calculation date.
   Confirm the saved loan/history remain. The calculation date and filters are
   view preferences and reset when reopening the section.
6. Try a fractional-rupee payment, an overpayment, editing/removing a repayment,
   filtering groups/directions, and cancelling deletion.
7. Verify that General transactions are unchanged. Remove only your test loan
   when finished; do not clear site data.

Database schema version 2 adds a `loans` object store to `personal-ledger`,
leaving the version 1 `transactions` store and index intact. A loan's terms,
payments, and commitments are saved atomically as one record. Concurrent stale
edits/deletes are rejected using the saved revision timestamp.
Prefer a single tab, and use **Reload loans** to get changes from other tabs.
An older app tab may need refreshing after this schema upgrade.

### Lending increment verification

- Full regression suite: **146 passing tests in seven files**, covering general
  transactions, monthly accrual, repayment allocation, validation, commitments,
  projection totals, UI workflows, stale edits, aborted writes and deletes.
- IndexedDB version 1 -> 2 migration test preserves existing transactions/index.
- Lint and strict TypeScript/production build pass.
- Loan calculation suite passes in Asia/Kolkata and Pacific/Apia timezones.
- Integrated Chromium checks: original loan entry, automatic split, closing
  amount, overdue commitments, expected cash flow, offline payment recording,
  persistence after refresh, and cancelling/confirming loan deletion.
- No horizontal overflow at 320, 390, 768, or 1280px with loan history/chart.
- Only the browser verification loan was removed afterward. Existing records
  were not cleared. Physical iPhone Safari remains a manual acceptance check.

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
- Required description (up to 200 characters), optional category (up to 50 characters),
  valid calendar date (years 1000-9999), and positive rupee amount with at most
  two decimal places. Category is a dropdown defaulting to **Other**; no selection
  is required. Blank categories also save as **Other**. Previously saved custom
  categories remain available when editing their records.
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
- `src/features/loans/`: lending workspace, forms, commitments, and cash-flow chart.
- `src/types/transaction.ts`: shared transaction types.
- `src/lib/money.ts`: exact paise parsing and rupee formatting.
- `src/lib/ledger.ts`: validation, calendar dates, filters and totals.
- `src/lib/db.ts`: versioned IndexedDB schema and atomic writes.
- `src/lib/loans.ts`: monthly interest, repayment allocation, due dates and projections.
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
