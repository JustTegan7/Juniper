import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import { parseSettings } from "@evergreen/core";
import { ebayListings, memberships, orderItems, orders, products, skuCounters, stockMovements, user } from "@evergreen/db";

const pg = new PGlite({ extensions: { btree_gist } });
const testDb = drizzle(pg);

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({
  db: () => testDb,
  batch: async (items: PromiseLike<unknown>[]) => {
    await pg.exec("BEGIN");
    try {
      const out: unknown[] = [];
      for (const q of items) out.push(await q);
      await pg.exec("COMMIT");
      return out;
    } catch (e) {
      await pg.exec("ROLLBACK");
      throw e;
    }
  },
}));

const { createBusiness } = await import("./workspace");
const { ForbiddenError } = await import("./ctx");
const { createItem, linkUpc, lookupInventory, mintSku, priceForLabel, receiveIntake } = await import("./inventory");
const { saveProduct, onHandFor } = await import("./products");
const { importOrder, pendingPushes } = await import("../ebay/sync");
type Ctx = import("./ctx").Ctx;

const inventory = {
  skuPrefix: "RG",
  categories: [
    { key: "game", label: "Game", skuCode: "G", ebayCategoryId: "139973" },
    { key: "other", label: "Other", skuCode: "O", ebayCategoryId: "" },
  ],
  conditions: ["Loose", "CIB"],
  buyTiers: [{ minCents: 0, ratePercent: 50 }],
};

async function seed(slug: string, role: Ctx["role"] = "owner") {
  const ws = await createBusiness({ name: `Shop ${slug}`, slug });
  const uid = `u-${slug}`;
  await testDb.insert(user).values({ id: uid, name: `Owner ${slug}`, email: `${slug}@x.test` });
  const [m] = await testDb.insert(memberships).values({ workspaceId: ws.id, userId: uid, role }).returning();
  const settings = parseSettings({ shop: { enabled: true }, inventory });
  const ctx = { userId: uid, name: "Tester", email: `${slug}@x.test`, role, membershipId: m!.id, workspace: { id: ws.id, name: `Shop ${slug}`, slug, settings } } as unknown as Ctx;
  return { ws, ctx };
}

const tetris = { name: "Tetris", category: "game", platformBrand: "Nintendo", platform: "Game Boy", marketValueCents: 1500, quantity: 2, condition: "Loose" };

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: fileURLToPath(new URL("../../../../packages/db/migrations", import.meta.url)) });
});
beforeEach(async () => {
  await pg.exec('TRUNCATE workspaces, "user" CASCADE');
});

describe("scan station", () => {
  it("creates an item with a minted SKU and starting stock", async () => {
    const { ctx } = await seed("shop-a");
    const m = await createItem(ctx, { ...tetris, upc: "045496730321" });
    expect(m).toMatchObject({ sku: "RG-G-000001", name: "Tetris", priceCents: 1500, marketValueCents: 1500, onHand: 2, subtitle: "Nintendo Game Boy", condition: "Loose", upc: "045496730321", categoryLabel: "Game" });
  });

  it("finds by SKU in any case, then UPC, then title, and stays inside the business", async () => {
    const { ctx } = await seed("shop-a");
    const { ctx: other } = await seed("shop-b");
    const m = await createItem(ctx, { ...tetris, upc: "045496730321" });
    await createItem(other, { ...tetris, upc: "045496730321" });
    expect((await lookupInventory(ctx, { code: m.sku.toLowerCase() })).map((x) => x.id)).toEqual([m.id]);
    expect((await lookupInventory(ctx, { code: "045496730321" })).map((x) => x.id)).toEqual([m.id]);
    expect((await lookupInventory(ctx, { code: "tetr" })).map((x) => x.id)).toEqual([m.id]);
    expect(await lookupInventory(ctx, { code: "100%_" })).toEqual([]);
  });

  it("never reuses a SKU, even one taken by hand", async () => {
    const { ctx, ws } = await seed("shop-a");
    await saveProduct(ctx, { sku: "RG-G-000001", name: "Typed by hand", price: "5" });
    expect(await mintSku(ws.id, ctx.workspace.settings.inventory, "game")).toBe("RG-G-000002");
    expect(await mintSku(ws.id, ctx.workspace.settings.inventory, "other")).toBe("RG-O-000003");
    expect((await testDb.select().from(skuCounters).where(eq(skuCounters.workspaceId, ws.id)))[0]!.next).toBe(4);
  });

  it("prices an item and its stack, and saves a scanned UPC", async () => {
    const { ctx } = await seed("shop-a");
    const a = await createItem(ctx, tetris);
    const [twin] = await receiveIntake(ctx, { lines: [{ productId: a.id, quantity: 1, priceCents: 900 }] });
    const m = await priceForLabel(ctx, { productId: a.id, marketValueCents: 2000, scannedCode: "045496730321", stackedIds: [twin!.id] });
    expect(m).toMatchObject({ priceCents: 2000, marketValueCents: 2000, upc: "045496730321" });
    const [t] = await testDb.select().from(products).where(eq(products.id, twin!.id));
    expect(t!.priceCents).toBe(2000);
  });

  it("receives an intake: same price on the item, other prices on a twin with its own SKU, reused next time", async () => {
    const { ctx, ws } = await seed("shop-a");
    const a = await createItem(ctx, tetris);
    const out = await receiveIntake(ctx, {
      lines: [
        { productId: a.id, quantity: 3 },
        { productId: a.id, quantity: 1, priceCents: 999 },
        { productId: a.id, quantity: 2, priceCents: 999 },
      ],
    });
    expect(out[0]!.id).toBe(a.id);
    expect(out[0]!.onHand).toBe(5);
    expect(out[1]!.id).not.toBe(a.id);
    expect(out[1]!.id).toBe(out[2]!.id);
    expect(out[1]).toMatchObject({ sku: "RG-G-000002", priceCents: 999, onHand: 3, platform: "Game Boy", condition: "Loose" });
    const again = await receiveIntake(ctx, { lines: [{ productId: a.id, quantity: 1, priceCents: 999 }] });
    expect(again[0]!.id).toBe(out[1]!.id);
    expect((await testDb.select().from(products).where(eq(products.workspaceId, ws.id))).length).toBe(2);
  });

  it("changes nothing when one intake line is bad", async () => {
    const { ctx, ws } = await seed("shop-a");
    const a = await createItem(ctx, tetris);
    await expect(receiveIntake(ctx, { lines: [{ productId: a.id, quantity: 1 }, { productId: "0190a000-0000-7000-8000-000000000000", quantity: 1 }] })).rejects.toThrow(/no longer exists/);
    expect((await onHandFor(ws.id, [a.id]))[a.id]).toBe(2);
  });

  it("shows a title's other conditions with a scanned copy, but not the same title on another platform", async () => {
    const { ctx } = await seed("shop-a");
    const sealed = await createItem(ctx, { ...tetris, condition: "Sealed", upc: "045496730321" });
    const loose = await createItem(ctx, { ...tetris, condition: "Loose" });
    const other = await createItem(ctx, { ...tetris, platform: "Game Boy Color" });
    const bySku = (await lookupInventory(ctx, { code: sealed.sku })).map((x) => x.id);
    expect(bySku.sort()).toEqual([sealed.id, loose.id].sort());
    expect(bySku).not.toContain(other.id);
    const byUpc = (await lookupInventory(ctx, { code: "045496730321" })).map((x) => x.id);
    expect(byUpc.sort()).toEqual([sealed.id, loose.id].sort());
  });

  it("links a UPC to every condition of a title that has none", async () => {
    const { ctx } = await seed("shop-a");
    const loose = await createItem(ctx, tetris);
    const cib = await createItem(ctx, { ...tetris, condition: "CIB" });
    const other = await createItem(ctx, { ...tetris, platform: "Game Boy Color" });
    const linked = await linkUpc(ctx, { productId: loose.id, upc: "045496730321" });
    expect(linked.map((m) => m.id).sort()).toEqual([loose.id, cib.id].sort());
    expect(linked.some((m) => m.id === other.id)).toBe(false);
    await expect(linkUpc(ctx, { productId: loose.id, upc: "abc" })).rejects.toThrow();
  });

  it("lets only managers change stock", async () => {
    const { ctx } = await seed("shop-a", "member");
    await expect(createItem(ctx, tetris)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await lookupInventory(ctx, { code: "x" })).toEqual([]);
  });
});

describe("eBay order import", () => {
  const order = (id: string, sku: string, quantity: number) => ({
    orderId: id,
    creationDate: "2026-12-01T10:00:00.000Z",
    buyer: { username: "buyer1" },
    pricingSummary: { priceSubtotal: { value: "30.00" }, deliveryCost: { value: "4.50" }, total: { value: "34.50" } },
    fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Ana B", contactAddress: { addressLine1: "1 Main", city: "Seattle", stateOrProvince: "WA", postalCode: "98101" } } } }],
    lineItems: [
      { lineItemId: "1", sku, title: "Tetris - Game Boy", quantity, lineItemCost: { value: "30.00" } },
      { lineItemId: "2", sku: "NOPE-1", title: "Mystery", quantity: 1, lineItemCost: { value: "0.00" } },
    ],
  });

  it("records a paid eBay order, takes stock once and keeps unknown lines", async () => {
    const { ctx, ws } = await seed("shop-a");
    const m = await createItem(ctx, tetris);
    await testDb.insert(ebayListings).values({ workspaceId: ws.id, productId: m.id, sku: m.sku, offerId: "o1", listingId: "l1", syncedQuantity: 2, syncedPriceCents: 1500 });
    expect(await importOrder(ws.id, order("E-1", m.sku.toLowerCase(), 1))).toBe(true);
    expect(await importOrder(ws.id, order("E-1", m.sku, 1))).toBe(false);
    const [o] = await testDb.select().from(orders).where(eq(orders.workspaceId, ws.id));
    expect(o).toMatchObject({ channel: "ebay", status: "paid", fulfillment: "ship", externalId: "E-1", totalCents: 3450, shippingCents: 450, customerName: "Ana B" });
    expect((o!.external as { unmatched: unknown[] }).unmatched).toHaveLength(1);
    expect(await testDb.select().from(orderItems).where(eq(orderItems.orderId, o!.id))).toHaveLength(1);
    expect((await onHandFor(ws.id, [m.id]))[m.id]).toBe(1);
    const [l] = await testDb.select().from(ebayListings).where(eq(ebayListings.productId, m.id));
    expect(l!.syncedQuantity).toBe(1);
  });

  it("floors stock at zero when eBay oversells, and skips cancelled orders", async () => {
    const { ctx, ws } = await seed("shop-a");
    const m = await createItem(ctx, tetris);
    await importOrder(ws.id, order("E-2", m.sku, 5));
    expect((await onHandFor(ws.id, [m.id]))[m.id]).toBe(0);
    const [mv] = await testDb.select().from(stockMovements).where(and(eq(stockMovements.productId, m.id), eq(stockMovements.reason, "ebay_sale")));
    expect(mv!.note).toMatch(/oversold by 3/);
    expect(await importOrder(ws.id, { ...order("E-3", m.sku, 1), cancelStatus: { cancelState: "CANCELED" } })).toBe(false);
  });
});

describe("eBay push list", () => {
  it("lists in stock items of kinds with an eBay category, and only what changed", async () => {
    const { ctx, ws } = await seed("shop-a");
    const game = await createItem(ctx, tetris);
    await createItem(ctx, { ...tetris, name: "Cable", category: "other", platform: undefined });
    const biz = { id: ws.id, name: "Shop shop-a", settings: ctx.workspace.settings };
    expect((await pendingPushes(biz)).map((t) => [t.product.id, t.quantity])).toEqual([[game.id, 2]]);
    await testDb.insert(ebayListings).values({ workspaceId: ws.id, productId: game.id, sku: game.sku, offerId: "o1", listingId: "l1", syncedQuantity: 2, syncedPriceCents: 1500 });
    expect(await pendingPushes(biz)).toEqual([]);
    await priceForLabel(ctx, { productId: game.id, marketValueCents: 1600 });
    expect((await pendingPushes(biz)).map((t) => t.quantity)).toEqual([2]);
  });
});
