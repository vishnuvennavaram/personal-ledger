# Personal Ledger

A mobile-friendly, local-first financial tracker built with React, TypeScript,
Vite and IndexedDB. Installable as a PWA on supported browsers, with offline
app-shell caching. Invite-only Google login uses Supabase; records remain local
per account. Financial cloud sync is not implemented.

## Sections

| Section | Features |
| --- | --- |
| Monthly Outlook | Selected-month outflow, separate expenses/investments, unpaid highlights and monthly stacked-bar Trends |
| SIP | Fund-wise plans, contributions, portfolio valuation and growth estimates |
| CC | Monthly card payments, averages, history and linked expenses |
| Chits | Installment schedules, assumed-paid investments and payout/closure tracking |
| Loans | One home loan and one personal loan, EMI schedules, part payments and rate resets |
| P2P | Lending/borrowing, interest, repayments, projections, statements and local attachments |
| Insurance | Annual policies, premium payments and in-app renewal reminders |
| Transactions | Additional income/expenses, linked records, date/type/category filters and CSV export |

## Key behaviour

- Outlook uses past actuals, current actuals plus remaining expectations, and
  future projections. Trends combines amber expenses and blue investments.
- Elapsed loan EMIs and chit installments are assumed paid, not bank-confirmed.
- Manage linked transactions in their owning section to avoid duplicate entries.
- Refresh resets filters/selections; open editors are protected from refresh.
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

Records and attachments are stored only in this browser profile. Clearing site
data, private browsing, storage eviction or losing the device can lose records.
Anyone with access to the browser profile may access them.
Account namespaces separate ordinary app access, not encryption or protection
from the browser-profile owner. Login does not synchronize phone/desktop data.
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

## Next work

See [Deployment guide](./docs/deployment.md) for Cloudflare Pages build settings,
approval requirements, root-path assumptions and update checks.
See [PROJECT-HANDOFF.md](./PROJECT-HANDOFF.md) for the pending tasks.
The login build is live at <https://personal-ledger-883.pages.dev>; the production
sign-in screen is verified. Invitation SQL and Pages public build variables are
user-confirmed. Verify successful Google login and account isolation before
inviting users. Financial RLS/storage and safe sync are subsequent milestones.
