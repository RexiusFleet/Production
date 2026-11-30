-- Rexius Production — web orders from Shopify, as they arrive (applied 2026-11-30).
-- Shopify sends each order to the "shopify-orders" Edge Function, which checks Shopify's signature and
-- stores the order here. Bulk Dispatch reads this table and turns bulk-delivery lines into arrivals.
-- Nothing in a browser can write to it; only the Edge Function (service role) can.

create table if not exists dispatch.shopify_orders (
  shop          text        not null,                 -- e.g. rexius-v2.myshopify.com
  order_id      bigint      not null,                 -- Shopify's order id
  order_name    text,                                 -- "#1234"
  payload       jsonb       not null,                 -- the order exactly as Shopify sent it
  topic         text,                                 -- last webhook topic seen (orders/create, orders/updated, orders/cancelled)
  cancelled_at  timestamptz,
  received_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (shop, order_id)
);
create index if not exists shopify_orders_received on dispatch.shopify_orders (received_at desc);

alter table dispatch.shopify_orders enable row level security;
revoke all on dispatch.shopify_orders from anon, authenticated;
grant select on dispatch.shopify_orders to authenticated;
grant usage on schema dispatch to service_role;
grant select, insert, update on dispatch.shopify_orders to service_role;

drop policy if exists shopify_orders_read on dispatch.shopify_orders;
create policy shopify_orders_read on dispatch.shopify_orders
  for select to authenticated using (dispatch.is_staff());
