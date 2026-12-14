import "server-only";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { auditLog, ebayConnections, ebayListings, orderItems, orders, products } from "@evergreen/db";
import { batch, db } from "../db";
import { auditRow } from "../audit";
import { ebayConfigured, ebayEnvironmentLabel } from "../ebay/client";
import { ensureStoreLocation, listBusinessPolicies, locationKeyFor, type BusinessPolicies } from "../ebay/account";
import { requestEbaySync } from "../ebay/trigger";
import { syncWorkspace, type SyncResult } from "../ebay/sync";
import { actorOf, requireManager, type Ctx } from "./ctx";

/** Everything the eBay page shows. Managers only. */
export async function ebayStatus(ctx: Ctx) {
  requireManager(ctx);
  const d = db();
  const ws = ctx.workspace.id;
  const configured = ebayConfigured();
  const [conn] = await d.select().from(ebayConnections).where(eq(ebayConnections.workspaceId, ws));
  const connected = configured && Boolean(conn?.refreshTokenEnc);

  let policies: BusinessPolicies | null = null;
  let policyError: string | null = null;
  if (connected) {
    try {
      policies = await listBusinessPolicies(ws, ctx.workspace.name);
    } catch (err) {
      policyError = err instanceof Error ? err.message : "Could not load business policies.";
    }
  }

  const [live, problems, recent] = await Promise.all([
    d.select({ id: ebayListings.id }).from(ebayListings).where(and(eq(ebayListings.workspaceId, ws), isNotNull(ebayListings.listingId), isNull(ebayListings.error))),
    d
      .select({ sku: ebayListings.sku, error: ebayListings.error, name: products.name })
      .from(ebayListings)
      .innerJoin(products, eq(products.id, ebayListings.productId))
      .where(and(eq(ebayListings.workspaceId, ws), isNotNull(ebayListings.error)))
      .orderBy(desc(ebayListings.updatedAt))
      .limit(100),
    d.select().from(orders).where(and(eq(orders.workspaceId, ws), eq(orders.channel, "ebay"))).orderBy(desc(orders.createdAt)).limit(20),
  ]);
  const items = recent.length ? await d.select().from(orderItems).where(and(eq(orderItems.workspaceId, ws), inArray(orderItems.orderId, recent.map((o) => o.id)))) : [];

  return {
    configured,
    environment: ebayEnvironmentLabel(),
    connected,
    policies,
    policyError,
    selected: {
      fulfillmentPolicyId: conn?.fulfillmentPolicyId ?? "",
      paymentPolicyId: conn?.paymentPolicyId ?? "",
      returnPolicyId: conn?.returnPolicyId ?? "",
      hasLocation: Boolean(conn?.merchantLocationKey),
    },
    lastSyncAt: conn?.lastSyncAt?.toISOString() ?? null,
    lastSyncError: conn?.lastSyncError ?? null,
    liveCount: live.length,
    problems: problems.map((p) => ({ sku: p.sku, name: p.name, error: p.error! })),
    recentSales: recent.map((o) => {
      const unmatched = ((o.external as { unmatched?: { title: string; quantity: number }[] } | null)?.unmatched ?? []).map((u) => `${u.quantity} x ${u.title} (no matching SKU)`);
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        totalCents: o.totalCents,
        createdAt: o.createdAt.toISOString(),
        items: [...items.filter((i) => i.orderId === o.id).map((i) => `${i.quantity} x ${i.name}`), ...unmatched].join(", "),
      };
    }),
  };
}

const settingsInput = z.object({
  fulfillmentPolicyId: z.string().trim().min(1, "Pick a shipping policy").max(40),
  paymentPolicyId: z.string().trim().min(1, "Pick a payment policy").max(40),
  returnPolicyId: z.string().trim().min(1, "Pick a return policy").max(40),
  /** Only needed the first time, to create the ship from location. */
  postalCode: z.string().trim().max(10).optional(),
});

/** Saves the policies every listing uses, creates the ship from location the first time, then starts listing. */
export async function saveListingSettings(ctx: Ctx, raw: unknown) {
  requireManager(ctx);
  const v = settingsInput.parse(raw);
  const d = db();
  const ws = ctx.workspace.id;
  const [conn] = await d.select().from(ebayConnections).where(eq(ebayConnections.workspaceId, ws));
  if (!conn?.refreshTokenEnc) throw new Error("Connect eBay first.");
  let merchantLocationKey = conn.merchantLocationKey;
  if (!merchantLocationKey) {
    if (!/^\d{5}(-\d{4})?$/.test(v.postalCode ?? "")) throw new Error("Enter a US ZIP code to ship from.");
    merchantLocationKey = await ensureStoreLocation(ws, locationKeyFor(ctx.workspace.slug), ctx.workspace.name, v.postalCode!);
  }
  const values = { fulfillmentPolicyId: v.fulfillmentPolicyId, paymentPolicyId: v.paymentPolicyId, returnPolicyId: v.returnPolicyId, merchantLocationKey };
  await batch([
    d.update(ebayConnections).set(values).where(eq(ebayConnections.id, conn.id)),
    d.insert(auditLog).values(auditRow(actorOf(ctx), "ebay", conn.id, "listing_settings", { fulfillmentPolicyId: conn.fulfillmentPolicyId, paymentPolicyId: conn.paymentPolicyId, returnPolicyId: conn.returnPolicyId, merchantLocationKey: conn.merchantLocationKey }, values)),
  ]);
  requestEbaySync(ws);
  return { message: "Saved. In stock items are being listed now; check back in a minute." };
}

export async function syncEbayNow(ctx: Ctx): Promise<SyncResult> {
  requireManager(ctx);
  return syncWorkspace(ctx.workspace.id, { budgetMs: 50_000 });
}

/** Forgets the tokens. Listings already on eBay stay up but stop syncing. */
export async function disconnectEbay(ctx: Ctx) {
  requireManager(ctx);
  const d = db();
  const [conn] = await d.select({ id: ebayConnections.id }).from(ebayConnections).where(eq(ebayConnections.workspaceId, ctx.workspace.id));
  if (!conn) return { message: "eBay was not connected." };
  await batch([
    d.update(ebayConnections).set({ refreshTokenEnc: null, refreshTokenExpiresAt: null, accessTokenEnc: null, accessTokenExpiresAt: null }).where(eq(ebayConnections.id, conn.id)),
    d.insert(auditLog).values(auditRow(actorOf(ctx), "ebay", conn.id, "disconnected")),
  ]);
  return { message: "eBay disconnected. Listings stay up on eBay but no longer sync." };
}
