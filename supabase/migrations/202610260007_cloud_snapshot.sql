begin;

create function public.get_ledger_snapshot()
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  result jsonb;
begin
  if caller is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;
  -- The same lock used by batch writes yields one consistent account snapshot.
  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  select coalesce(jsonb_agg(jsonb_build_object(
    'collection', collection, 'record_id', record_id, 'data', data,
    'deleted', deleted, 'revision', revision, 'updated_at', updated_at
  ) order by collection, record_id), '[]'::jsonb)
  into result from public.ledger_records where owner_id = caller;
  if octet_length(result::text) > 16777216 then
    raise exception 'Cloud snapshot exceeds 16 MiB. Sync requires a paginated snapshot protocol; local data is unchanged.'
      using errcode = '54000';
  end if;
  return jsonb_build_object('owner_id', caller, 'records', result);
end;
$$;
revoke all on function public.get_ledger_snapshot() from public, anon;
grant execute on function public.get_ledger_snapshot() to authenticated;

commit;
