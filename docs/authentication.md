# Invite-only Google login

This milestone adds Supabase Google authentication, a server-managed invite
check and a separate local IndexedDB ledger per approved account. Financial
cloud storage and explicit manual sync are implemented locally but not deployed;
the required migrations 001-008 are applied remotely. Hosted authenticated
verification remains pending; see [cloud storage and setup](./cloud-storage.md).
Login alone never activates financial uploads.
The application is intended for 10-30 invited people, using free plans only.
Never enable paid upgrades automatically; pause or migrate if free limits or
terms stop meeting the requirement.

## Supabase and Google setup

The administrator has reported completing the free Supabase project, Google
OAuth web client, Google provider configuration and redirect settings.
The user confirmed successful live approved-account sign-in and uninvited-account
denial.

- Google OAuth authorized JavaScript origins:
  `https://personal-ledger-883.pages.dev` and `http://127.0.0.1:5173`.
- Google's authorized redirect URI must be the exact callback URL shown in
  Supabase's Google provider settings: `https://<project-ref>.supabase.co/auth/v1/callback`.
- Supabase Site URL: `https://personal-ledger-883.pages.dev`.
- Supabase redirect allowlist: `https://personal-ledger-883.pages.dev/` and
  `http://127.0.0.1:5173/`. Avoid wildcard production redirects.
- If Google's consent screen is in Testing, also add each invited Google
  account to Google's test-user list. A Supabase invitation does not do this.
- Keep Google's client secret only in Supabase's provider configuration.
  Never put it, a service-role key or a database password in frontend variables.

## Apply the invite check

Run [the migration](../supabase/migrations/202610260001_invite_access.sql)
once through the project's Supabase SQL Editor as the administrator. It creates
the private allowlist and the authenticated `public.is_ledger_member()` RPC.
Keep `public` available through the Data API; do **not** expose `private`.
The migration does not seed any email addresses or upload financial records.

Then add the first approved Google email using a separate administrator query:

```sql
insert into private.ledger_invites (email)
values ('your-google-email@example.com')
on conflict (email) do update set active = true;
```

Use lowercase, trimmed addresses. Add later members the same way. To revoke:

```sql
update private.ledger_invites
set active = false
where email = 'your-google-email@example.com';
```

The RPC checks the caller's verified Supabase account and matching verified
Google identity. It accepts no caller-supplied email/user ID and returns only a
boolean. Anonymous calls and direct client reads/writes to the allowlist are
denied. Unapproved people may still create a Supabase Auth identity through
Google; they cannot open the ledger. This is invite-only **application access**,
not a signup-prevention hook.

## Administrator member management

The optional [administrator migration](../supabase/migrations/202610260002_invite_admin.sql)
must run **after** the original invitation migration. It assigns the existing,
confirmed `vennavaram45@gmail.com` account's UUID to a private administrator
table. That Google account must have signed in and remain an active invited
member. The transaction fails explicitly if the account does not exist.

After applying this migration and deploying the admin UI, sign in as the
administrator and select **Manage member access** above the ledger:

- Enter a Google email and select **Approve email**. This creates or reactivates
  its invitation; it does not email the person or invite them in Google Cloud.
- The list shows approved/revoked addresses. **Revoke** requires confirmation;
  **Approve** reactivates a revoked member.
- Administrator accounts cannot be revoked through this UI or its RPC.
  Role assignment/removal stays in the trusted SQL Editor; members cannot
  promote themselves. The UI does not expose financial data for other members.
- Every list/update RPC independently enforces current verified membership and
  a server-stored administrator UUID. Ordinary and anonymous users cannot list
  invitations, edit them or read/write the private administrator table.
- Revocation does not delete local records or remotely wipe an open session.
  Access locks on the next membership check. Google Testing-mode users still
  need manual addition to Google's test-user list.

This is manual email approval only: there is no access-request inbox. If the
admin migration is missing or a network request fails, the page displays an
administrator-check error with a retry action; it never assumes admin access.
The financial ledger's existing membership check remains unchanged.

Membership is rechecked on startup, focus, reconnect and auth-session events.
Revocation is not an immediate remote wipe or continuous online enforcement:
an already-open offline ledger can continue operating until a check completes.
Local storage is not encrypted and the browser-profile owner can inspect it.
Financial cloud tables enforce owner-based RLS plus membership checks;
the frontend gate alone never authorizes cloud financial operations.

## Frontend configuration

Copy [the environment template](../.env.example) to ignored `.env.local` for
local development. The developer's local public project configuration is
already present. On Cloudflare Pages, add these **production build** variables:

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project HTTPS URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Public key starting `sb_publishable_` |

These values are intentionally embedded in public JavaScript. Do not use
secret keys. Rebuild/redeploy after setting or changing them. Preview builds
need their own explicit configuration and approved redirect URLs; do not
broaden the production allowlist just to enable arbitrary previews.
Missing/invalid configuration shows a locked setup error, never an unprotected
ledger. A missing RPC or network failure also keeps access locked with an error
and retry action.

## Local data and offline behavior

- The original `personal-ledger` dummy database is left untouched. New records
  use `personal-ledger:user:<Supabase UUID>` on this browser origin.
- Switching between accounts that have opened a ledger requires a page reload.
  This discards pending callbacks/file reads from the former account before
  another account's database can open.
- Sign-out locks and unmounts the ledger immediately, discards unsaved forms
  after confirmation, and retains saved local records. Failed sign-out stays
  locked and displays an explicit retry action.
- Online verification is required every time the account ledger is opened
  after a page load. Offline reopening shows the cached shell but cannot open
  financial sections. Local operations in an already-open verified session
  remain available offline. A secure offline-unlock policy is future work.
- Hosting and login alone do not synchronize records. Manual sync is off until
  each device explicitly reviews both complete ledgers, verifies both backups,
  chooses a source and confirms setup. Sync tokens are verified online for the
  displayed UUID and pinned for one run. No focus/reconnect/background upload
  occurs. Setup and sync APIs independently enforce active membership.
- Backups are unencrypted and not account-bound. Restore deliberately imports
  into the currently approved account's local ledger; verify the displayed
  account and backup ownership first. Never share another person's backup.

## Verification before inviting others

1. Apply the SQL, add the first email and set Pages build variables.
2. With deployment approval, push/redeploy and open the production site online.
3. Confirm approved Google login, save/reload dummy data and test sign-out.
4. Confirm an uninvited Google account sees “Invitation required” and no ledger.
5. Invite a second test account; confirm it cannot see the first account's
   records/attachments. Switching back restores only the first account's data.
6. Revoke a test invitation and confirm the next access check locks it.
7. Test wrong Google test-user/redirect configuration, offline startup, retry
   after reconnect, mobile sign-in, and updated PWA installation/reopening.

Automated tests exercise the frontend gate, local namespaces and the migration
in an embedded PostgreSQL runtime with representative Supabase auth tables and
roles. They do not replace testing the actual project's OAuth identity fields,
Data API grants, dashboard configuration or live mobile flow.
