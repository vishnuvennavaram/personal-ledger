begin;

drop policy ledger_attachment_no_delete on storage.objects;
create policy ledger_attachment_delete on storage.objects
for delete to authenticated
using (
  bucket_id = 'ledger-attachments'
  and public.can_access_ledger_attachment(name)
);

create function public.delete_my_server_data()
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null or not public.is_ledger_member() then
    raise exception 'Active ledger membership required.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(caller::text, 0));
  delete from public.ledger_records where owner_id = caller;
  delete from private.ledger_write_receipts where owner_id = caller;
  delete from private.ledger_setup_receipts where owner_id = caller;
end;
$$;
revoke all on function public.delete_my_server_data() from public, anon;
grant execute on function public.delete_my_server_data() to authenticated;

commit;
