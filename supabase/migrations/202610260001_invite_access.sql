begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.ledger_invites (
  email text primary key check (email = lower(btrim(email)) and email <> ''),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table private.ledger_invites enable row level security;
revoke all on table private.ledger_invites from public, anon, authenticated;

-- Only the current, confirmed Google identity can match an administrator invite.
create function public.is_ledger_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.ledger_invites as invite
    join auth.users as account on lower(account.email) = invite.email
    join auth.identities as identity on identity.user_id = account.id
    where account.id = (select auth.uid())
      and account.email_confirmed_at is not null
      and identity.provider = 'google'
      and lower(identity.identity_data ->> 'email') = invite.email
      and identity.identity_data ->> 'email_verified' = 'true'
      and invite.active
  );
$$;

revoke all on function public.is_ledger_member() from public, anon;
grant usage on schema public to authenticated;
grant execute on function public.is_ledger_member() to authenticated;

commit;
