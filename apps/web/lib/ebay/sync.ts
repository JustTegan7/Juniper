import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { auditLog, ebayConnections, ebayListings, orderCounters, orderItems, orders, products, stockMovements, uuidv7, workspaces } from "@evergreen/db";
import { categoryFor, parseDetails, parseSettings, type WorkspaceSettings } from "@evergreen/core";
import { batch, db } from "../db";
import { auditRow } from "../audit";
import { onHandFor } from "../services/products";
import { EbayApiError, MARKETPLACE_ID, ebayConfigured, ebayFetch } from "./client";
import { aspectsFor, centsOf, conditionFor, ebayImageUrl, ebayMoney, listingDescription, listingTitle, type ListingSource } from "./listing";

/*
 * Juniper's stock ledger is the source of truth. Every sync for a business:
 *   1. imports new eBay orders as Juniper orders (channel "ebay"), taking their stock off here, then
 *   2. pushes each product's quantity and price to its eBay listing, creating the listing the first time it is in stock.
 * Orders are always imported before quantities are pushed, so a push never refills a listing that just sold out.
 */

/** Re-read this far behind the last import in case eBay indexes an order late. */
const ORDER_OVERLAP_MS = 15 * 60 * 1000;
/** Items pushed to eBay at once. */
const PUSH_CONCURRENCY = 6;
/** How long one sync may hold the business's lease. Longer than any budget, so a crashed sync frees it on its own. */
const LEASE = sql`now() + interval '6 minutes'`;

export type SyncResult =
  | { status: "skipped"; reason: string }
  | { status: "ok"; ordersImported: number; listingsPushed: number; listingErrors: number; listingsRemaining: number }
  | { status: "error"; error: string };

type Conn = typeof ebayConnections.$inferSelect;
type Biz = { id: string; name: string; settings: WorkspaceSettings };

/**
 * Syncs one business. If a sync is already running for it anywhere, asks that one to make another pass and returns.
 * Never throws: background syncs are not awaited, and an unhandled rejection would take the server down.
 */
export async function syncWorkspace(workspaceId: string, opts: { budgetMs?: number } = {}): Promise<SyncResult> {
  try {
    if (!ebayConfigured()) return { status: "skipped", reason: "eBay keys are not set up on this server." };
    const d = db();
    const [held] = await d
      .update(ebayConnections)
      .set({ syncLeaseUntil: LEASE, syncAgain: false })
      .where(and(eq(ebayConnections.workspaceId, workspaceId), isNotNull(ebayConnections.refreshTokenEnc), or(isNull(ebayConnections.syncLeaseUntil), lt(ebayConnections.syncLeaseUntil, sql`now()`))))
      .returning();
    if (!held) {
      const r = await d.update(ebayConnections).set({ syncAgain: true }).where(and(eq(ebayConnections.workspaceId, workspaceId), isNotNull(ebayConnections.refreshTokenEnc))).returning({ id: ebayConnections.id });
      return { status: "skipped", reason: r.length ? "A sync is already running. It will pick up this change." : "eBay is not connected." };
    }
    const [ws] = await d.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    if (!ws) return { status: "skipped", reason: "Business not found." };
    const biz: Biz = { id: ws.id, name: ws.name, settings: parseSettings(ws.settings) };
    const deadline = Date.now() + (opts.budgetMs ?? 200_000);
    try {
      let result: SyncResult;
      let conn: Conn = held;
      for (let pass = 0; ; pass++) {
        result = await runPass(biz, conn, deadline);
        if (pass >= 2 || Date.now() > deadline) break;
        const [again] = await d.update(ebayConnections).set({ syncAgain: false, syncLeaseUntil: LEASE }).where(and(eq(ebayConnections.id, conn.id), eq(ebayConnections.syncAgain, true))).returning();
        if (!again) break;
        conn = again;
      }
      return result;
    } finally {
      await d.update(ebayConnections).set({ syncLeaseUntil: null }).where(eq(ebayConnections.id, held.id)).catch(() => {});
    }
  } catch (err) {
    return failed(err);
  }
}

/** Every connected business, one after another, within one budget. Used by the cron route. */
export async function syncAllConnected(budgetMs: number) {
  const deadline = Date.now() + budgetMs;
  const rows = await db().select({ workspaceId: ebayConnections.workspaceId }).from(ebayConnections).where(and(isNotNull(ebayConnections.refreshTokenEnc), isNull(ebayConnections.deletedAt)));
  const results: Record<string, SyncResult> = {};
  for (const r of rows) {
    const left = deadline - Date.now();
    if (left < 10_000) break;
    results[r.workspaceId] = await syncWorkspace(r.workspaceId, { budgetMs: left - 5_000 });
  }
  return results;
}

function failed(err: unknown): SyncResult & { status: "error" } {
  console.error("eBay sync failed:", err);
  return { status: "error", error: err instanceof Error ? err.message : String(err) };
}

async function runPass(biz: Biz, conn: Conn, deadline: number): Promise<SyncResult> {
  const d = db();
  const startedAt = new Date();
  try {
    const ordersImported = await importOrders(biz, conn.ordersSyncedThrough ?? startedAt);
    await d.update(ebayConnections).set({ ordersSyncedThrough: startedAt }).where(eq(ebayConnections.id, conn.id));
    const defaults = conn.fulfillmentPolicyId && conn.paymentPolicyId && conn.returnPolicyId && conn.merchantLocationKey ? { fulfillmentPolicyId: conn.fulfillmentPolicyId, paymentPolicyId: conn.paymentPolicyId, returnPolicyId: conn.returnPolicyId, merchantLocationKey: conn.merchantLocationKey } : null;
    const { pushed, errors, remaining } = defaults ? await pushInventory(biz, defaults, deadline) : { pushed: 0, errors: 0, remaining: 0 };
    await d
      .update(ebayConnections)
      .set({
        lastSyncAt: startedAt,
        lastSyncError: !defaults ? "Pick listing policies and a ship from ZIP code to start listing." : remaining > 0 ? `${remaining} item${remaining === 1 ? "" : "s"} still to push. The next sync carries on.` : null,
      })
      .where(eq(ebayConnections.id, conn.id));
    return { status: "ok", ordersImported, listingsPushed: pushed, listingErrors: errors, listingsRemaining: remaining };
  } catch (err) {
    const result = failed(err);
    await d.update(ebayConnections).set({ lastSyncAt: startedAt, lastSyncError: result.error }).where(eq(ebayConnections.id, conn.id)).catch(() => {});
    return result;
  }
}

// ---------------------------------------------------------------------------
// eBay sales to Juniper orders

export type EbayOrder = {
  orderId: string;
  creationDate?: string;
  cancelStatus?: { cancelState?: string };
  buyer?: { username?: string };
  pricingSummary?: { priceSubtotal?: { value: string }; deliveryCost?: { value: string }; total?: { value: string } };
  fulfillmentStartInstructions?: {
    shippingStep?: { shipTo?: { fullName?: string; email?: string; contactAddress?: { addressLine1?: string; addressLine2?: string; city?: string; stateOrProvince?: string; postalCode?: string } } };
  }[];
  lineItems: { lineItemId: string; sku?: string; title: string; quantity: number; lineItemCost?: { value: string } }[];
};

async function importOrders(biz: Biz, since: Date): Promise<number> {
  const from = new Date(since.getTime() - ORDER_OVERLAP_MS).toISOString();
  // eBay wants the brackets percent encoded and the rest of the filter literal.
  const filter = `creationdate:%5B${from}..%5D`;
  let imported = 0;
  for (let offset = 0; ; offset += 200) {
    const page = await ebayFetch<{ orders?: EbayOrder[] }>(biz.id, `/sell/fulfillment/v1/order?filter=${filter}&limit=200&offset=${offset}`);
    const list = page.orders ?? [];
    for (const o of list) if (await importOrder(biz.id, o)) imported++;
    if (list.length < 200) break;
  }
  return imported;
}

/**
 * Records one eBay order as a paid Juniper order and takes its stock off. Returns false when it was already imported
 * or was cancelled. Lines whose SKU matches no product are kept on the order for staff to look at.
 */
export async function importOrder(workspaceId: string, order: EbayOrder): Promise<boolean> {
  // A cancelled order never took stock, or eBay put it back.
  if (order.cancelStatus?.cancelState === "CANCELED") return false;
  const d = db();
  const [existing] = await d.select({ id: orders.id }).from(orders).where(and(eq(orders.workspaceId, workspaceId), eq(orders.channel, "ebay"), eq(orders.externalId, order.orderId)));
  if (existing) return false;

  const skus = [...new Set(order.lineItems.map((l) => l.sku?.trim().toUpperCase()).filter((s): s is string => Boolean(s)))];
  const found = skus.length ? await d.select().from(products).where(and(eq(products.workspaceId, workspaceId), inArray(products.sku, skus))) : [];
  const bySku = new Map(found.map((p) => [p.sku, p]));
  const onHand = await onHandFor(workspaceId, found.map((p) => p.id));

  const matched: { productId: string; sku: string; name: string; unitPriceCents: number; quantity: number }[] = [];
  const unmatched: { sku: string | null; title: string; quantity: number }[] = [];
  for (const li of order.lineItems) {
    const p = li.sku ? bySku.get(li.sku.trim().toUpperCase()) : undefined;
    if (!p) {
      unmatched.push({ sku: li.sku ?? null, title: li.title, quantity: li.quantity });
      continue;
    }
    matched.push({ productId: p.id, sku: p.sku, name: li.title || p.name, unitPriceCents: Math.round(centsOf(li.lineItemCost) / Math.max(li.quantity, 1)), quantity: li.quantity });
  }
  // One stock row per product (the ledger allows one per order, product and reason).
  const perProduct = new Map<string, number>();
  for (const m of matched) perProduct.set(m.productId, (perProduct.get(m.productId) ?? 0) + m.quantity);

  const lineTotal = order.lineItems.reduce((n, l) => n + centsOf(l.lineItemCost), 0);
  const subtotal = order.pricingSummary?.priceSubtotal ? centsOf(order.pricingSummary.priceSubtotal) : lineTotal;
  const shipping = centsOf(order.pricingSummary?.deliveryCost);
  const total = order.pricingSummary?.total ? centsOf(order.pricingSummary.total) : subtotal + shipping;
  const to = order.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo;
  const addr = to?.contactAddress;
  const paidAt = order.creationDate ? new Date(order.creationDate) : new Date();

  const [counter] = await d
    .insert(orderCounters)
    .values({ workspaceId, next: 2 })
    .onConflictDoUpdate({ target: orderCounters.workspaceId, set: { next: sql`${orderCounters.next} + 1` } })
    .returning({ next: orderCounters.next });
  const orderId = uuidv7();
  const oversold: string[] = [];

  // The unique index on (business, channel, external id) makes a racing second import fail as a whole.
  await batch([
    d.insert(orders).values({
      id: orderId,
      workspaceId,
      orderNumber: counter!.next - 1,
      channel: "ebay",
      status: "paid",
      fulfillment: "ship",
      subtotalCents: subtotal,
      shippingCents: shipping,
      totalCents: total,
      customerName: to?.fullName ?? order.buyer?.username ?? null,
      customerEmail: null,
      shipTo: addr ? { name: to?.fullName ?? "", line1: addr.addressLine1 ?? "", line2: addr.addressLine2 ?? "", city: addr.city ?? "", state: addr.stateOrProvince ?? "", zip: addr.postalCode ?? "" } : null,
      paidAt: Number.isNaN(paidAt.getTime()) ? new Date() : paidAt,
      externalId: order.orderId,
      external: { source: "ebay", buyer: order.buyer?.username ?? null, unmatched },
    }),
    ...(matched.length ? [d.insert(orderItems).values(matched.map((m) => ({ workspaceId, orderId, ...m })))] : []),
    ...[...perProduct].flatMap(([productId, qty]) => {
      const have = Math.max(onHand[productId] ?? 0, 0);
      const take = Math.min(qty, have);
      if (take < qty) oversold.push(productId);
      return take > 0
        ? [d.insert(stockMovements).values({ workspaceId, productId, delta: -take, reason: "ebay_sale" as const, orderId, note: take < qty ? `eBay order ${order.orderId}, oversold by ${qty - take}` : `eBay order ${order.orderId}` })]
        : [];
    }),
    // eBay already lowered its own listing quantity for this sale.
    ...[...perProduct].map(([productId, qty]) =>
      d.update(ebayListings).set({ syncedQuantity: sql`${ebayListings.syncedQuantity} - ${qty}` }).where(and(eq(ebayListings.productId, productId), gte(ebayListings.syncedQuantity, qty))),
    ),
    d.insert(auditLog).values(auditRow({ workspaceId, userId: null, label: "eBay sync" }, "order", orderId, "ebay_imported", undefined, { ebayOrderId: order.orderId, oversold, unmatched: unmatched.length })),
  ]);
  if (oversold.length || unmatched.length) console.warn(`eBay order ${order.orderId}: ${oversold.length} oversold, ${unmatched.length} unknown SKU`);
  return true;
}

// ---------------------------------------------------------------------------
// Juniper stock to eBay listings

type Defaults = { fulfillmentPolicyId: string; paymentPolicyId: string; returnPolicyId: string; merchantLocationKey: string };
type Listing = typeof ebayListings.$inferSelect;
type Product = typeof products.$inferSelect;
type Todo = { product: Product; quantity: number; listing: Listing | undefined };

/** What needs pushing: anything whose quantity or price differs from what eBay last got. */
export async function pendingPushes(biz: Biz): Promise<Todo[]> {
  const d = db();
  const [all, listings] = await Promise.all([
    d.select().from(products).where(eq(products.workspaceId, biz.id)),
    d.select().from(ebayListings).where(eq(ebayListings.workspaceId, biz.id)),
  ]);
  const onHand = await onHandFor(biz.id, all.map((p) => p.id));
  const byProduct = new Map(listings.map((l) => [l.productId, l]));
  const todo: Todo[] = [];
  for (const p of all) {
    const listing = byProduct.get(p.id);
    const forSale = p.active && !p.deletedAt;
    const quantity = forSale ? Math.max(onHand[p.id] ?? 0, 0) : 0;
    // Kinds with no eBay category are never listed.
    if (!listing && (quantity === 0 || !categoryFor(biz.settings.inventory, p.category).ebayCategoryId)) continue;
    const upToDate = listing?.offerId && !listing.error && listing.syncedQuantity === quantity && listing.syncedPriceCents === p.priceCents;
    if (!upToDate) todo.push({ product: p, quantity, listing });
  }
  // Never tried before ones that failed last time, so a pile of failures cannot use up every sync.
  return todo.sort((a, b) => Number(Boolean(a.listing?.error)) - Number(Boolean(b.listing?.error)));
}

async function pushInventory(biz: Biz, defaults: Defaults, deadline: number) {
  const todo = await pendingPushes(biz);
  let pushed = 0;
  let errors = 0;
  let next = 0;
  async function worker() {
    while (next < todo.length && Date.now() < deadline) {
      const t = todo[next++]!;
      try {
        await pushItem(biz, t, defaults);
        pushed++;
      } catch (err) {
        errors++;
        await saveListing(biz.id, t, { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  await Promise.all(Array.from({ length: PUSH_CONCURRENCY }, worker));
  return { pushed, errors, remaining: todo.length - next };
}

async function saveListing(workspaceId: string, t: Todo, values: Partial<typeof ebayListings.$inferInsert>) {
  await db()
    .insert(ebayListings)
    .values({ workspaceId, productId: t.product.id, sku: t.product.sku, ...values })
    .onConflictDoUpdate({ target: ebayListings.productId, set: { sku: t.product.sku, ...values } });
}

async function pushItem(biz: Biz, t: Todo, defaults: Defaults) {
  const { product: p, quantity, listing } = t;
  const sku = p.sku;
  const price = ebayMoney(p.priceCents);
  const ok = (ids: { offerId: string; listingId: string | null }) => saveListing(biz.id, t, { ...ids, syncedQuantity: quantity, syncedPriceCents: p.priceCents, error: null });

  // Fast path: a live listing only needs its quantity and price revised. A listing that sat at 0 may have been
  // ended by eBay, so it goes the long way and is published again.
  if (listing?.offerId && listing.listingId && !listing.error && listing.syncedQuantity !== 0) {
    const res = await ebayFetch<{ responses: { statusCode: number; errors?: EbayApiError["errors"] }[] }>(biz.id, "/sell/inventory/v1/bulk_update_price_quantity", {
      method: "POST",
      body: { requests: [{ sku, shipToLocationAvailability: { quantity }, offers: [{ offerId: listing.offerId, availableQuantity: quantity, price }] }] },
    });
    const bad = res.responses.find((r) => r.statusCode >= 400);
    if (bad) throw new EbayApiError(bad.statusCode, bad.errors ?? []);
    await ok({ offerId: listing.offerId, listingId: listing.listingId });
    return;
  }

  const category = categoryFor(biz.settings.inventory, p.category);
  if (!category.ebayCategoryId) throw new Error(`Set an eBay category for ${category.label} in Settings, Inventory.`);
  const imageUrl = ebayImageUrl((p.images as string[] | null)?.[0]);
  if (!imageUrl) throw new Error("Add a photo before it can be listed on eBay.");

  const src: ListingSource = { name: p.name, condition: p.condition, upc: p.upc, details: parseDetails(p.details) };
  const description = listingDescription(src, biz.settings.inventory.listingFooter || `Sold by ${biz.name}.`);
  await step("Saving item", () =>
    ebayFetch(biz.id, `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, {
      method: "PUT",
      body: {
        availability: { shipToLocationAvailability: { quantity } },
        ...conditionFor(src),
        product: { title: listingTitle(src), description, aspects: aspectsFor(src), imageUrls: [imageUrl], ...(p.upc && { upc: [p.upc] }) },
      },
    }),
  );

  const offer = {
    sku,
    marketplaceId: MARKETPLACE_ID,
    format: "FIXED_PRICE",
    availableQuantity: quantity,
    categoryId: category.ebayCategoryId,
    listingDescription: description,
    listingPolicies: { fulfillmentPolicyId: defaults.fulfillmentPolicyId, paymentPolicyId: defaults.paymentPolicyId, returnPolicyId: defaults.returnPolicyId },
    merchantLocationKey: defaults.merchantLocationKey,
    pricingSummary: { price },
  };
  let offerId = listing?.offerId ?? (await findOfferId(biz.id, sku));
  if (offerId) {
    const id = offerId;
    await step("Updating offer", () => ebayFetch(biz.id, `/sell/inventory/v1/offer/${id}`, { method: "PUT", body: offer }));
  } else {
    ({ offerId } = await step("Creating offer", () => ebayFetch<{ offerId: string }>(biz.id, "/sell/inventory/v1/offer", { method: "POST", body: offer })));
  }

  let listingId = listing?.listingId ?? null;
  if (quantity > 0) {
    try {
      ({ listingId } = await ebayFetch<{ listingId: string }>(biz.id, `/sell/inventory/v1/offer/${offerId}/publish`, { method: "POST" }));
    } catch (err) {
      // Publishing an offer that is already live can fail. That is fine as long as it is in fact published.
      const current = await ebayFetch<{ status: string; listing?: { listingId: string } }>(biz.id, `/sell/inventory/v1/offer/${offerId}`);
      if (current.status !== "PUBLISHED") {
        if (err instanceof Error) err.message = `Publishing: ${err.message}`;
        throw err;
      }
      listingId = current.listing?.listingId ?? listingId;
    }
  }
  await ok({ offerId: offerId!, listingId });
}

/** Prefixes an error with the step that failed, so the eBay page says where. */
async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof Error) err.message = `${label}: ${err.message}`;
    throw err;
  }
}

async function findOfferId(workspaceId: string, sku: string): Promise<string | null> {
  try {
    const res = await ebayFetch<{ offers?: { offerId: string; format: string }[] }>(workspaceId, `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${MARKETPLACE_ID}`);
    return res.offers?.find((o) => o.format === "FIXED_PRICE")?.offerId ?? null;
  } catch (err) {
    if (err instanceof EbayApiError && err.status === 404) return null;
    throw err;
  }
}
