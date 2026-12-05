# Authentication

Google sign-in uses Supabase Auth and a server-side invitation check. Login
does not sync records. The production login build is live. Migration 009 for
owner-initiated server deletion is applied, but the hosted deletion flow still
needs testing. See [cloud storage and sync](./cloud-storage.md).

## Internal/local mode

Set `VITE_AUTH_MODE=local` for an internal server or a local-only build that
must open without sign-in. This mode uses the browser-local ledger database,
shows normal user sections, and omits account controls, cloud sync, and admin
controls. It does not grant server access or create an authenticated account.
Do not enable it for a public or shared deployment.

## Google and Supabase settings

- Google authorized origins: `https://personal-ledger-883.pages.dev` and
  `http://127.0.0.1:5173`.
- Google redirect URI: the exact Supabase callback shown in its Google provider
  settings (`https://<project-ref>.supabase.co/auth/v1/callback`).
- Supabase Site URL: `https://personal-ledger-883.pages.dev`.
- Allow redirects only for the production site and local development URL.
- If Google's consent screen is in Testing, add each user as a Google test user.
- Keep Google client secrets, database passwords and service-role keys out of
  frontend variables and source code.

## Invitations and admin access

Apply [migration 001](../supabase/migrations/202610260001_invite_access.sql)
once in the Supabase SQL Editor. It creates a private invite list and the
membership check. Keep `public` available through the Data API; do not expose
the `private` schema.

Add or revoke invitations using the trusted SQL Editor:

```sql
insert into private.ledger_invites (email)
values ('person@example.com')
on conflict (email) do update set active = true;

update private.ledger_invites
set active = false
where email = 'person@example.com';
```

Use lowercase, trimmed emails. Uninvited users may create an Auth identity but
cannot open the ledger; this is application access control, not signup
prevention.

Admin UI actions approve or revoke one email at a time. Apply
[migration 002](../supabase/migrations/202610260002_invite_admin.sql) before
enabling them. Admin role changes remain a trusted SQL operation. Admin status
does not grant access to another user's financial data.

Revocation blocks future membership checks but does not erase local records or
instantly lock an already-open offline session. Local browser data is not
encrypted.

## Frontend configuration

For local development, copy `.env.example` to ignored `.env.local`. For Pages,
set these public build variables:

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project HTTPS URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Public publishable key |

Vite embeds these values in public JavaScript; never use secret keys. Missing
configuration or failed membership checks must keep the ledger locked.

## Local data and sync

- Each approved account uses a separate IndexedDB namespace on this browser.
  Sign-out locks the UI but retains saved local records.
- A fresh page load needs online account/invitation verification. An already
  open verified ledger can continue local work offline.
- After login, first sync automatically keeps cloud data, applies queued local
  changes, and leaves unqueued device-only records on this browser. Auto sync
  turns on after setup; the top control can turn it off.
- **Sign out** warns before erasing this account's local records, attachments,
  pending saves and sync setup. Cloud data and downloaded exports remain. Cancel
  the warning to stay signed in and keep local data.
- CSV/PDF exports are unencrypted reports, not restorable backups.
- Owner deletion removes server records, receipts and attachments only. It
  does not erase local data, Auth identity or downloaded exports. The hosted
  flow has not been tested.
- **Erase** removes local records, attachments, pending saves and sync setup for
  this account on this browser only. It does not change cloud data or sign-in.

## Before inviting users

1. Confirm the invitation migration, first approved email and Pages variables.
2. With deployment approval, verify approved and uninvited Google sign-in.
3. Test a second account, account switching, revocation and sign-out with dummy
   data. Confirm neither account can access the other's cloud records/files.
4. Test offline startup, mobile sign-in and PWA reopening. Do not use real
   financial records for sync or deletion testing.

Local tests do not replace verification of the actual Google identity fields,
Supabase grants, OAuth configuration or mobile browser behavior.
