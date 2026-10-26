begin;

create table private.ledger_write_receipts (
  owner_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  changes jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, operation_id)
);
alter table private.ledger_write_receipts enable row level security;
revoke all on table private.ledger_write_receipts from public, anon, authenticated;

-- All client writes must use the receipt protocol, not bypass retry protection.
revoke insert (owner_id, collection, record_id, data, deleted)
  on public.ledger_records from authenticated;
revoke update (data, deleted) on public.ledger_records from authenticated;

create function public.apply_ledger_batch(operation_id uuid, changes jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  prior private.ledger_write_receipts%rowtype;
  change jsonb;
  saved public.ledger_records%rowtype;
  records jsonb := '[]'::jsonb;
  result jsonb;
begin
  if caller is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;
  if operation_id is null or changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'An operation ID and an array of changes are required.' using errcode = '22023';
  end if;
  if jsonb_array_length(changes) not between 1 and 1000
    or octet_length(changes::text) > 2097152 then
    raise exception 'A batch must contain 1-1000 changes and at most 2 MiB of JSON.' using errcode = '22023';
  end if;

  -- Serialize one account's writes and receipt checks in the same transaction.
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  select * into prior from private.ledger_write_receipts receipt
    where receipt.owner_id = caller and receipt.operation_id = apply_ledger_batch.operation_id;
  if found then
    if prior.changes <> changes then
      raise exception 'This operation ID was already used with different changes.' using errcode = '22023';
    end if;
    return prior.result;
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    if jsonb_typeof(change) <> 'object' then
      raise exception 'Each change must be an object.' using errcode = '22023';
    end if;
    if not (change ?& array['collection', 'record_id', 'data', 'deleted'])
      or (select count(*) from jsonb_object_keys(change)) <> 4
      or jsonb_typeof(change -> 'collection') <> 'string'
      or jsonb_typeof(change -> 'record_id') <> 'string'
      or jsonb_typeof(change -> 'deleted') <> 'boolean' then
      raise exception 'Each change requires only collection, record_id, data and deleted.' using errcode = '22023';
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(changes) item
    group by item ->> 'collection', item ->> 'record_id' having count(*) > 1
  ) then
    raise exception 'A batch cannot contain duplicate record keys.' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes)
    order by value ->> 'collection', value ->> 'record_id'
  loop
    insert into public.ledger_records(owner_id, collection, record_id, data, deleted)
      values (
        caller, change ->> 'collection', change ->> 'record_id',
        nullif(change -> 'data', 'null'::jsonb), (change ->> 'deleted')::boolean
      )
      on conflict (owner_id, collection, record_id) do update
        set data = excluded.data, deleted = excluded.deleted
      returning * into saved;
    records := records || jsonb_build_array(jsonb_build_object(
      'collection', saved.collection, 'record_id', saved.record_id,
      'revision', saved.revision, 'updated_at', saved.updated_at, 'deleted', saved.deleted
    ));
  end loop;
  result := jsonb_build_object('operation_id', operation_id, 'records', records);
  insert into private.ledger_write_receipts(owner_id, operation_id, changes, result)
    values(caller, operation_id, changes, result);
  return result;
end;
$$;

revoke all on function public.apply_ledger_batch(uuid, jsonb) from public, anon;
grant execute on function public.apply_ledger_batch(uuid, jsonb) to authenticated;

commit;
