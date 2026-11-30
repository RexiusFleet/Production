# shopify-orders

Receives order webhooks from Shopify and stores them in `dispatch.shopify_orders` (Rexius Production).
Bulk Dispatch reads that table and lists bulk-delivery orders under Intake → Arrivals.

- URL to give Shopify: `https://fxajnoeoclnbggbkkpxn.supabase.co/functions/v1/shopify-orders`
- Secret (entered by an owner in Supabase → Edge Functions → Secrets): `SHOPIFY_WEBHOOK_SECRET`
  — the signing secret shown at the bottom of Shopify admin → Settings → Notifications → Webhooks.
  For more than one store, put the secrets in the one value separated by commas.
- Webhooks to create in Shopify (format JSON): Order creation, Order update, Order cancellation.
- Anything not signed with the secret is refused. No Shopify admin token is used or stored.
