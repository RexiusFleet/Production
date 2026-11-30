// Rexius Production — "shopify-orders": receives order webhooks from Shopify.
// Shopify signs every webhook with the store's webhook secret; anything not signed with it is refused.
// The order is stored as sent in dispatch.shopify_orders, where Bulk Dispatch picks it up.
// Secrets (entered by an owner in Supabase → Edge Functions → Secrets):
//   SHOPIFY_WEBHOOK_SECRET   the signing secret shown on Shopify's Webhooks page
//                            (several stores: separate the secrets with commas)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function sign(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  let s = ""; mac.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}
function same(a: string, b: string): boolean {            // constant-time compare
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "GET") return json({ ok: true, ready: !!Deno.env.get("SHOPIFY_WEBHOOK_SECRET") });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const secrets = (Deno.env.get("SHOPIFY_WEBHOOK_SECRET") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!secrets.length) return json({ error: "The Shopify webhook secret has not been added yet" }, 503);

  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.length > 2_000_000) return json({ error: "too large" }, 413);
  const given = req.headers.get("X-Shopify-Hmac-Sha256") || "";
  let ok = false;
  for (const s of secrets) if (same(await sign(s, raw), given)) ok = true;
  if (!ok) return json({ error: "signature does not match" }, 401);

  let order: any;
  try { order = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ error: "not JSON" }, 400); }
  const shop = (req.headers.get("X-Shopify-Shop-Domain") || "").toLowerCase().slice(0, 120);
  const topic = (req.headers.get("X-Shopify-Topic") || "").slice(0, 60);
  const id = Number(order?.id);
  if (!shop || !Number.isFinite(id) || id <= 0) return json({ error: "no shop or order id" }, 400);

  const row = {
    shop, order_id: id, order_name: String(order.name || "").slice(0, 40), payload: order, topic,
    cancelled_at: order.cancelled_at || null, updated_at: new Date().toISOString(),
  };
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/shopify_orders?on_conflict=shop,order_id`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "Content-Profile": "dispatch",
      apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
      Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || ""}`,
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(row),
  });
  if (!r.ok) return json({ error: "could not store the order: " + (await r.text()).slice(0, 200) }, 500);   // Shopify will retry
  return json({ ok: true });
});
