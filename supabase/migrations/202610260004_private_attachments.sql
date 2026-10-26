begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ledger-attachments', 'ledger-attachments', false, 10485760,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/gif',
    'image/webp', 'image/avif', 'image/bmp']
);

create function public.can_access_ledger_attachment(object_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    public.is_ledger_member()
    and split_part(object_name, '/', 1) = (select auth.uid())::text
    and object_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}$',
    false
  );
$$;
revoke all on function public.can_access_ledger_attachment(text) from public;
grant execute on function public.can_access_ledger_attachment(text) to anon, authenticated;

-- Keep this bucket private even if another bucket uses broad permissive policies.
create policy ledger_attachment_boundary on storage.objects
as restrictive for all to public
using (
  bucket_id <> 'ledger-attachments'
  or public.can_access_ledger_attachment(name)
)
with check (
  bucket_id <> 'ledger-attachments'
  or public.can_access_ledger_attachment(name)
);

create policy ledger_attachment_read on storage.objects
for select to authenticated
using (
  bucket_id = 'ledger-attachments'
  and public.can_access_ledger_attachment(name)
);

create policy ledger_attachment_insert on storage.objects
for insert to authenticated
with check (
  bucket_id = 'ledger-attachments'
  and public.can_access_ledger_attachment(name)
);

-- Versions are immutable until a reviewed cleanup/deletion protocol is available.
create policy ledger_attachment_no_update on storage.objects
as restrictive for update to public
using (bucket_id <> 'ledger-attachments')
with check (bucket_id <> 'ledger-attachments');

create policy ledger_attachment_no_delete on storage.objects
as restrictive for delete to public
using (bucket_id <> 'ledger-attachments');

commit;
