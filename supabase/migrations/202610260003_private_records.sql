begin;

create table public.ledger_records (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  collection text not null check (collection in (
    'transactions', 'loans', 'creditCards', 'cardPayments',
    'equityContributions', 'equityPortfolio', 'homeLoans', 'chits', 'insurancePolicies'
  )),
  record_id text not null check (length(record_id) between 1 and 200),
  data jsonb,
  deleted boolean not null default false,
  revision bigint not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, collection, record_id),
  check (
    (deleted and data is null)
    or (not deleted and data is not null and jsonb_typeof(data) = 'object'
      and data ? 'id' and jsonb_typeof(data -> 'id') = 'string'
      and data ->> 'id' = record_id)
  ),
  check (collection <> 'equityPortfolio' or record_id = 'primary'),
  check (collection <> 'homeLoans' or record_id in ('primary', 'personal'))
);

alter table public.ledger_records enable row level security;
alter table public.ledger_records force row level security;
revoke all on public.ledger_records from public, anon, authenticated;
grant select on public.ledger_records to authenticated;
grant insert (owner_id, collection, record_id, data, deleted)
  on public.ledger_records to authenticated;
grant update (data, deleted) on public.ledger_records to authenticated;

create policy ledger_records_read on public.ledger_records
  for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_ledger_member()));
create policy ledger_records_insert on public.ledger_records
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.is_ledger_member()));
create policy ledger_records_update on public.ledger_records
  for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_ledger_member()))
  with check (owner_id = (select auth.uid()) and (select public.is_ledger_member()));

create function private.stamp_ledger_record()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if TG_OP = 'INSERT' then
    new.revision := 1;
  else
    new.revision := old.revision + 1;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function private.stamp_ledger_record() from public, anon, authenticated;

create trigger stamp_ledger_record
before insert or update on public.ledger_records
for each row execute function private.stamp_ledger_record();

comment on table public.ledger_records is
  'Owner-private local-record envelopes. Last server-accepted write wins per record; deletions remain as tombstones. Attachment bytes are not supported here.';

commit;
