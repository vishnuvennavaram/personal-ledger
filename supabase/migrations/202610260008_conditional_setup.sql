begin;

create table private.ledger_setup_receipts (
  owner_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  expected jsonb not null,
  desired jsonb,
  canceled boolean not null default false,
  primary key(owner_id, operation_id)
);
alter table private.ledger_setup_receipts enable row level security;
revoke all on private.ledger_setup_receipts from public, anon, authenticated;

-- A null desired ledger acknowledges adoption of the reviewed cloud snapshot.
create function public.initialize_ledger(operation_id uuid, expected jsonb, desired jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  prior private.ledger_setup_receipts%rowtype;
  current_snapshot jsonb;
  changes jsonb;
begin
  if caller is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;
  if operation_id is null or expected is null or jsonb_typeof(expected) <> 'object'
    or expected ->> 'owner_id' is distinct from caller::text
    or jsonb_typeof(expected -> 'records') is distinct from 'array'
    or octet_length(expected::text) > 16777216
    or (desired is not null and (
      jsonb_typeof(desired) <> 'array' or octet_length(desired::text) > 1048576
      or jsonb_array_length(desired) > 1000
    )) then
    raise exception 'Invalid or oversized setup request.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  select * into prior from private.ledger_setup_receipts receipt
    where receipt.owner_id = caller and receipt.operation_id = initialize_ledger.operation_id;
  if found then
    if prior.canceled then
      raise exception 'Setup was canceled. Start a new reviewed setup.' using errcode = '22023';
    end if;
    if prior.expected is distinct from expected or prior.desired is distinct from desired then
      raise exception 'Setup operation ID was already used with different data.' using errcode = '22023';
    end if;
    return jsonb_build_object('operation_id', operation_id);
  end if;
  if exists(select 1 from private.ledger_write_receipts receipt
    where receipt.owner_id = caller and receipt.operation_id = initialize_ledger.operation_id) then
    raise exception 'Operation ID already belongs to a queued save.' using errcode = '22023';
  end if;
  current_snapshot := public.get_ledger_snapshot();
  if current_snapshot <> expected then
    raise exception 'Cloud ledger changed after review. Review and back up both ledgers again.' using errcode = '40001';
  end if;
  if desired is not null then
    if exists(select 1 from jsonb_array_elements(desired) item
      where jsonb_typeof(item) <> 'object'
        or item -> 'deleted' is distinct from 'false'::jsonb
        or jsonb_typeof(item -> 'collection') is distinct from 'string'
        or jsonb_typeof(item -> 'record_id') is distinct from 'string') then
      raise exception 'Setup requires live records only.' using errcode = '22023';
    end if;
    select desired || coalesce(jsonb_agg(jsonb_build_object(
      'collection', saved.collection, 'record_id', saved.record_id,
      'data', null, 'deleted', true
    )), '[]'::jsonb) into changes
    from public.ledger_records saved
    where saved.owner_id = caller and not saved.deleted and not exists(
      select 1 from jsonb_array_elements(desired) item
      where item ->> 'collection' = saved.collection and item ->> 'record_id' = saved.record_id
    );
    if jsonb_array_length(changes) > 0 then
      perform public.apply_ledger_batch(operation_id, changes);
    end if;
  end if;
  insert into private.ledger_setup_receipts(owner_id, operation_id, expected, desired)
    values(caller, operation_id, expected, desired);
  return jsonb_build_object('operation_id', operation_id);
end;
$$;
revoke all on function public.initialize_ledger(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.initialize_ledger(uuid, jsonb, jsonb) to authenticated;

create function public.cancel_ledger_initialization(operation_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare caller uuid := auth.uid();
begin
  if caller is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;
  if operation_id is null then raise exception 'Operation ID required.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  if exists(select 1 from private.ledger_setup_receipts receipt
    where receipt.owner_id = caller and receipt.operation_id = cancel_ledger_initialization.operation_id
      and not receipt.canceled)
    or exists(select 1 from private.ledger_write_receipts receipt
    where receipt.owner_id = caller and receipt.operation_id = cancel_ledger_initialization.operation_id) then
    raise exception 'Setup already committed. Retry setup to finish local activation; cancellation is unsafe.' using errcode = '22023';
  end if;
  insert into private.ledger_setup_receipts(owner_id, operation_id, expected, desired, canceled)
    values(caller, operation_id, '{}'::jsonb, null, true) on conflict do nothing;
  return jsonb_build_object('operation_id', operation_id, 'canceled', true);
end;
$$;
revoke all on function public.cancel_ledger_initialization(uuid) from public, anon;
grant execute on function public.cancel_ledger_initialization(uuid) to authenticated;

-- Never let a setup-only UUID later become a new ordinary save.
alter function public.apply_ledger_batch(uuid, jsonb) rename to apply_ledger_batch_internal;
-- PL/pgSQL parameter qualification is textual and must follow the new name.
do $$
begin
  execute replace(
    pg_get_functiondef('public.apply_ledger_batch_internal(uuid,jsonb)'::regprocedure),
    'apply_ledger_batch.operation_id', 'apply_ledger_batch_internal.operation_id'
  );
end;
$$;
revoke all on function public.apply_ledger_batch_internal(uuid, jsonb) from public, anon, authenticated;
create function public.apply_ledger_batch(operation_id uuid, changes jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  if exists(select 1 from private.ledger_setup_receipts receipt
    where receipt.owner_id = auth.uid() and receipt.operation_id = apply_ledger_batch.operation_id) then
    raise exception 'Operation ID belongs to first-sync setup.' using errcode = '22023';
  end if;
  return public.apply_ledger_batch_internal(operation_id, changes);
end;
$$;
revoke all on function public.apply_ledger_batch(uuid, jsonb) from public, anon;
grant execute on function public.apply_ledger_batch(uuid, jsonb) to authenticated;

commit;
