-- Dept 14 (Specialty) — order sheets (2026-12-08).
-- The customer's "This Pallet Contains" PDFs can be uploaded on the Sales page; the dashboard reads them into
-- draft orders and keeps each PDF with the order it made. orders.sheets lists them as [{path, name}];
-- the files sit in the private bucket dept14-orders under orders/<order id>/.

alter table dept14.orders add column if not exists sheets jsonb not null default '[]'::jsonb;
alter table dept14.orders drop constraint if exists orders_sheets_array;
alter table dept14.orders add constraint orders_sheets_array check (jsonb_typeof(sheets) = 'array');

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dept14-orders', 'dept14-orders', false, 10485760, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists dept14_orders_sheets_read on storage.objects;
create policy dept14_orders_sheets_read on storage.objects for select to authenticated using (bucket_id = 'dept14-orders');
drop policy if exists dept14_orders_sheets_upload on storage.objects;
create policy dept14_orders_sheets_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'dept14-orders' and name ~ '^orders/[0-9a-f-]{36}/[A-Za-z0-9_-]{1,70}\.pdf$');
drop policy if exists dept14_orders_sheets_delete on storage.objects;
create policy dept14_orders_sheets_delete on storage.objects for delete to authenticated using (bucket_id = 'dept14-orders');
