begin;

create table private.ledger_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table private.ledger_admins enable row level security;
revoke all on table private.ledger_admins from public, anon, authenticated;

do $$
declare
  admin_id uuid;
begin
  select id into admin_id from auth.users
  where lower(email) = 'vennavaram45@gmail.com' and email_confirmed_at is not null;
  if admin_id is null then
    raise exception 'The administrator must sign in with Google before this migration runs.';
  end if;
  insert into private.ledger_admins(user_id) values (admin_id);
end;
$$;

create function public.is_ledger_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select public.is_ledger_member() and exists (
    select 1 from private.ledger_admins where user_id = (select auth.uid())
  );
$$;

create function public.list_ledger_invites()
returns table(email text, active boolean)
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.is_ledger_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  return query select invite.email, invite.active
    from private.ledger_invites invite order by invite.email;
end;
$$;

create function public.set_ledger_invite(invite_email text, invite_active boolean)
returns void
language plpgsql security definer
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
    raise exception 'Enter a valid email address and access status.' using errcode = '22023';
  end if;
  if not invite_active and exists (
    select 1 from private.ledger_admins admin
    join auth.users account on account.id = admin.user_id
    where lower(account.email) = normalized_email
  ) then
    raise exception 'Administrator access cannot be revoked here.' using errcode = '22023';
  end if;
  insert into private.ledger_invites(email, active)
    values (normalized_email, invite_active)
    on conflict (email) do update set active = excluded.active;
end;
$$;

revoke all on function public.is_ledger_admin() from public, anon;
revoke all on function public.list_ledger_invites() from public, anon;
revoke all on function public.set_ledger_invite(text, boolean) from public, anon;
grant execute on function public.is_ledger_admin() to authenticated;
grant execute on function public.list_ledger_invites() to authenticated;
grant execute on function public.set_ledger_invite(text, boolean) to authenticated;

commit;
