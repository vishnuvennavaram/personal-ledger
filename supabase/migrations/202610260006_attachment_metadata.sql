begin;

alter table public.ledger_records drop constraint ledger_records_collection_check;
alter table public.ledger_records add constraint ledger_records_collection_check check (
  collection in ('transactions', 'loans', 'creditCards', 'cardPayments',
    'equityContributions', 'equityPortfolio', 'homeLoans', 'chits',
    'insurancePolicies', 'loanDocuments')
);

create function private.validate_attachment_metadata()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  document public.ledger_records%rowtype;
begin
  if new.collection not in ('loanDocuments', 'loans') then return null; end if;
  if new.collection = 'loanDocuments' then
    select * into document from public.ledger_records
      where owner_id = new.owner_id and collection = 'loanDocuments' and record_id = new.record_id;
    if document.deleted then return null; end if;
    if not (document.data ?& array['loanId', 'name', 'createdAt', 'objectPath', 'mimeType', 'size', 'sha256'])
      or jsonb_typeof(document.data -> 'loanId') <> 'string'
      or jsonb_typeof(document.data -> 'name') <> 'string'
      or length(document.data ->> 'name') not between 1 and 255
      or jsonb_typeof(document.data -> 'createdAt') <> 'string'
      or jsonb_typeof(document.data -> 'size') <> 'number'
      or (document.data ->> 'size') !~ '^[0-9]+$'
      or (document.data ->> 'size')::numeric not between 1 and 10485760
      or jsonb_typeof(document.data -> 'sha256') <> 'string'
      or (document.data ->> 'sha256') !~ '^[0-9a-f]{64}$'
      or jsonb_typeof(document.data -> 'mimeType') <> 'string'
      or document.data ->> 'mimeType' not in (
        'application/pdf', 'image/jpeg', 'image/png', 'image/gif',
        'image/webp', 'image/avif', 'image/bmp'
      )
      or jsonb_typeof(document.data -> 'objectPath') <> 'string'
      or split_part(document.data ->> 'objectPath', '/', 1) <> document.owner_id::text
      or split_part(document.data ->> 'objectPath', '/', 2) <> document.data ->> 'loanId'
      or split_part(document.data ->> 'objectPath', '/', 3) <> document.record_id
      or (document.data ->> 'objectPath') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}$'
    then raise exception 'Invalid attachment metadata.' using errcode = '22023'; end if;
    perform (document.data ->> 'createdAt')::timestamptz;
    if not exists (
      select 1 from public.ledger_records parent
      where parent.owner_id = document.owner_id and parent.collection = 'loans'
        and parent.record_id = document.data ->> 'loanId' and not parent.deleted
    ) then raise exception 'Attachment requires a live loan owned by the caller.' using errcode = '23503'; end if;
    if not exists (
      select 1 from storage.objects object
      where object.bucket_id = 'ledger-attachments' and object.name = document.data ->> 'objectPath'
    ) then raise exception 'Upload the private attachment before saving its metadata.' using errcode = '23503'; end if;
  elsif exists (
    select 1 from public.ledger_records parent
    join public.ledger_records attachment on attachment.owner_id = parent.owner_id
      and attachment.collection = 'loanDocuments' and not attachment.deleted
      and attachment.data ->> 'loanId' = parent.record_id
    where parent.owner_id = new.owner_id and parent.collection = 'loans'
      and parent.record_id = new.record_id and parent.deleted
  ) then
    raise exception 'Loan deletion must include its attachment tombstones.' using errcode = '23503';
  end if;
  return null;
end;
$$;
revoke all on function private.validate_attachment_metadata() from public, anon, authenticated;

create constraint trigger validate_attachment_metadata
after insert or update on public.ledger_records
deferrable initially deferred
for each row execute function private.validate_attachment_metadata();

commit;
