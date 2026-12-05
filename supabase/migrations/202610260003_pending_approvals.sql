begin;

alter table private.ledger_invites
  add column if not exists approval_status text;

update private.ledger_invites
set approval_status = case when active then 'approved' else 'revoked' end
where approval_status is null;

alter table private.ledger_invites
  alter column approval_status set not null,
  alter column approval_status set default 'pending';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'ledger_invites_approval_status_check'
      and conrelid = 'private.ledger_invites'::regclass
  ) then
    alter table private.ledger_invites
      add constraint ledger_invites_approval_status_check
      check (approval_status in ('pending', 'approved', 'revoked'));
  end if;
end;
$$;

drop function if exists public.list_ledger_invites();
create function public.list_ledger_invites()
returns table(email text, active boolean, approval_status text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_ledger_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  return query select invite.email, invite.active, invite.approval_status
    from private.ledger_invites invite order by invite.email;
end;
$$;

drop function if exists public.request_ledger_access();
create function public.request_ledger_access()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_email text;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  select lower(account.email)
  into account_email
  from auth.users account
  join auth.identities identity on identity.user_id = account.id
  where account.id = (select auth.uid())
    and account.email_confirmed_at is not null
    and identity.provider = 'google'
    and lower(identity.identity_data ->> 'email') = lower(account.email)
    and identity.identity_data ->> 'email_verified' = 'true';

  if account_email is null or account_email = '' then
    raise exception 'A confirmed Google identity is required.' using errcode = '28000';
  end if;

  insert into private.ledger_invites(email, active, approval_status)
  values (account_email, false, 'pending')
  on conflict (email) do nothing;
end;
$$;

drop function if exists public.set_ledger_invite(text, boolean);
create function public.set_ledger_invite(invite_email text, invite_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(invite_email));
begin
  if not public.is_ledger_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  if normalized_email is null or length(normalized_email) > 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or invite_active is null then
    raise exception 'Enter a valid Google email and access status.' using errcode = '22023';
  end if;
  if not invite_active and exists (
    select 1
    from private.ledger_admins admin
    join auth.users account on account.id = admin.user_id
    where lower(account.email) = normalized_email
  ) then
    raise exception 'Administrator access cannot be revoked here.' using errcode = '22023';
  end if;

  insert into private.ledger_invites(email, active, approval_status)
  values (
    normalized_email,
    invite_active,
    case when invite_active then 'approved' else 'revoked' end
  )
  on conflict (email) do update
    set active = excluded.active,
        approval_status = excluded.approval_status;
end;
$$;

revoke all on function public.list_ledger_invites() from public, anon;
revoke all on function public.request_ledger_access() from public, anon;
revoke all on function public.set_ledger_invite(text, boolean) from public, anon;
grant execute on function public.list_ledger_invites() to authenticated;
grant execute on function public.request_ledger_access() to authenticated;
grant execute on function public.set_ledger_invite(text, boolean) to authenticated;

commit;
