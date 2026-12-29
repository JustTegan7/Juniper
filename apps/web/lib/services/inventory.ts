import "server-only";
import { and, asc, desc, eq, getTableColumns, ilike, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLog, products, skuCounters, stockMovements, uuidv7 } from "@evergreen/db";
import { categoryFor, formatSku, looksLikeUpc, parseDetails, subtitleOf, type InventorySettings } from "@evergreen/core";
import { batch, db } from "../db";
import { auditRow } from "../audit";
import { requestEbaySync } from "../ebay/trigger";
import { actorOf, requireManager, type Ctx } from "./ctx";

/**
 * Scan station: find stock by printed SKU, retail UPC or title, price it from a price guide value, take bought-in
 * copies into stock and mint SKUs for label printing. Reads are open to the team; every change is managers only.
 */

export type InventoryMatch = {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  categoryLabel: string;
  subtitle: string;
  platform: string | null;
  condition: string | null;
  upc: string | null;
  priceCents: number;
  marketValueCents: number | null;
  onHand: number;
  active: boolean;
};

const onHandExpr = sql<number>`(select coalesce(sum(sm.delta), 0)::int from stock_movements sm where sm.product_id = "products"."id")`;
const platformExpr = sql<string | null>`${products.details}->>'platform'`;

type Row = typeof products.$inferSelect & { onHand: number };

function toMatch(settings: InventorySettings, r: Row): InventoryMatch {
  const details = parseDetails(r.details);
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    category: r.category,
    categoryLabel: categoryFor(settings, r.category).label,
    subtitle: subtitleOf(details),
    platform: details.platform ?? null,
    condition: r.condition,
    upc: r.upc,
    priceCents: r.priceCents,
    marketValueCents: r.marketValueCents,
    onHand: Number(r.onHand),
    active: r.active,
  };
}

function selectRows() {
  return db().select({ ...getTableColumns(products), onHand: onHandExpr }).from(products);
}

const live = (ws: string) => and(eq(products.workspaceId, ws), isNull(products.deletedAt));

/** Most copies in stock first, out of stock last, then by title. */
function byStock(rows: InventoryMatch[]) {
  return rows.sort((a, b) => b.onHand - a.onHand || a.name.localeCompare(b.name));
}

const lookupInput = z.object({ code: z.string().trim().max(120) });

/** A printed SKU wins, then a retail UPC, then a title search. */
export async function lookupInventory(ctx: Ctx, raw: unknown): Promise<InventoryMatch[]> {
  const { code } = lookupInput.parse(raw);
  if (!code) return [];
  const ws = ctx.workspace.id;
  const settings = ctx.workspace.settings.inventory;

  // SKUs are stored in capitals, so a scanner stuck on lower case still matches.
  const bySku = await selectRows().where(and(live(ws), eq(products.sku, code.toUpperCase()))).limit(1);
  if (bySku.length) return byStock((await withOtherConditions(ws, bySku)).map((r) => toMatch(settings, r)));

  if (looksLikeUpc(code)) {
    const byUpc = await selectRows().where(and(live(ws), eq(products.upc, code)));
    if (byUpc.length) return byStock((await withOtherConditions(ws, byUpc)).map((r) => toMatch(settings, r)));
  }

  const pattern = `%${code.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const byName = await selectRows()
    .where(and(live(ws), ilike(products.name, pattern)))
    .orderBy(desc(onHandExpr), asc(products.name))
    .limit(30);
  return byStock(byName.map((r) => toMatch(settings, r)));
}

/**
 * The scanned copies plus every other condition of the same title (same name, category and platform), so
 * scanning a sealed copy's label also shows the loose copies on file. A title search finds them by name already.
 */
async function withOtherConditions(ws: string, found: Row[]): Promise<Row[]> {
  const seen = new Set(found.map((r) => r.id));
  const titles = new Map(found.map((r) => [[r.category ?? "", r.name.toLowerCase(), (parseDetails(r.details).platform ?? "").toLowerCase()].join("|"), r]));
  const more = await Promise.all(
    [...titles.values()].map((r) =>
      selectRows()
        .where(
          and(
            live(ws),
            sql`lower(${products.name}) = ${r.name.toLowerCase()}`,
            sql`${products.category} is not distinct from ${r.category}`,
            sql`coalesce(lower(${platformExpr}), '') = ${(parseDetails(r.details).platform ?? "").toLowerCase()}`,
          ),
        )
        .limit(30),
    ),
  );
  return [...found, ...more.flat().filter((r) => !seen.has(r.id) && (seen.add(r.id), true))];
}

/** Console brand and model pairs already in stock, for the new item form. */
export async function listPlatforms(ctx: Ctx): Promise<{ brand: string; model: string }[]> {
  const rows = await db()
    .selectDistinct({ brand: sql<string>`coalesce(${products.details}->>'platformBrand', '')`, model: sql<string>`${platformExpr}` })
    .from(products)
    .where(and(live(ctx.workspace.id), sql`${platformExpr} is not null`))
    .orderBy(sql`1`, sql`2`)
    .limit(500);
  return rows.filter((r) => r.model);
}

async function loadMatches(ctx: Ctx, ids: string[]): Promise<InventoryMatch[]> {
  if (!ids.length) return [];
  const rows = await selectRows().where(and(eq(products.workspaceId, ctx.workspace.id), inArray(products.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, toMatch(ctx.workspace.settings.inventory, r)]));
  return ids.map((id) => byId.get(id)).filter((m): m is InventoryMatch => Boolean(m));
}

/**
 * The next never-used SKU for a category. The counter only goes up, and a number already taken (an imported
 * label, a hand-typed SKU) is skipped, so two items never share a printed barcode.
 */
export async function mintSku(workspaceId: string, settings: InventorySettings, categoryKey: string | null): Promise<string> {
  const d = db();
  const code = categoryFor(settings, categoryKey).skuCode;
  for (let attempt = 0; attempt < 50; attempt++) {
    const [c] = await d
      .insert(skuCounters)
      .values({ workspaceId, next: 2 })
      .onConflictDoUpdate({ target: skuCounters.workspaceId, set: { next: sql`${skuCounters.next} + 1` } })
      .returning({ next: skuCounters.next });
    const sku = formatSku(settings.skuPrefix, code, c!.next - 1);
    const [taken] = await d.select({ id: products.id }).from(products).where(and(eq(products.workspaceId, workspaceId), eq(products.sku, sku))).limit(1);
    if (!taken) return sku;
  }
  throw new Error("Could not find a free SKU. Check the SKU counter.");
}

const cents = z.coerce.number().int().min(1, "Enter a value above zero").max(10_000_000);

const priceInput = z.object({
  productId: z.uuid(),
  marketValueCents: cents,
  /** What was scanned to find it. A retail UPC is saved on the product if it has none. */
  scannedCode: z.string().trim().max(120).optional(),
  /** Other records of the same item (same title, platform and condition). They get the same price so the stack stays consistent. */
  stackedIds: z.array(z.uuid()).max(50).default([]),
});

/** Records the price guide value and sets the selling price from it. Stock is added separately by receiveIntake. */
export async function priceForLabel(ctx: Ctx, raw: unknown): Promise<InventoryMatch> {
  requireManager(ctx);
  const v = priceInput.parse(raw);
  const d = db();
  const ws = ctx.workspace.id;
  const ids = [...new Set([v.productId, ...v.stackedIds])];
  const before = await d.select().from(products).where(and(live(ws), inArray(products.id, ids)));
  const main = before.find((p) => p.id === v.productId);
  if (!main) throw new Error("That item was not found.");
  const pricing = { marketValueCents: v.marketValueCents, priceCents: v.marketValueCents };
  const upc = v.scannedCode && looksLikeUpc(v.scannedCode) && !main.upc ? v.scannedCode : undefined;
  await batch([
    d.update(products).set(pricing).where(and(live(ws), inArray(products.id, before.map((p) => p.id)))),
    ...(upc ? [d.update(products).set({ upc }).where(eq(products.id, main.id))] : []),
    ...before
      .filter((p) => p.priceCents !== pricing.priceCents || p.marketValueCents !== pricing.marketValueCents)
      .map((p) => d.insert(auditLog).values(auditRow(actorOf(ctx), "product", p.id, "priced", { priceCents: p.priceCents, marketValueCents: p.marketValueCents }, pricing))),
  ]);
  requestEbaySync(ws);
  const [m] = await loadMatches(ctx, [main.id]);
  return m!;
}

const intakeInput = z.object({
  lines: z
    .array(
      z.object({
        productId: z.uuid(),
        quantity: z.coerce.number().int().min(1).max(999),
        /** Selling price for these copies. Left out, they go on the product at its own price. */
        priceCents: cents.optional(),
      }),
    )
    .min(1, "Scan something into the intake first")
    .max(200),
});

/**
 * Takes a batch of bought-in copies into stock in one go. Copies at the product's own price go on it. Copies at
 * another price go on a twin product (same title, kind, platform and condition) that already has that price, or a
 * new twin with its own SKU, so the register charges what the label says. Returns the product each line landed on.
 */
export async function receiveIntake(ctx: Ctx, raw: unknown): Promise<InventoryMatch[]> {
  requireManager(ctx);
  const { lines } = intakeInput.parse(raw);
  const d = db();
  const ws = ctx.workspace.id;
  const settings = ctx.workspace.settings.inventory;
  const found = await d.select().from(products).where(and(live(ws), inArray(products.id, [...new Set(lines.map((l) => l.productId))])));
  const byId = new Map(found.map((p) => [p.id, p]));

  const creates: (typeof products.$inferInsert)[] = [];
  const planned = new Map<string, string>();
  const targets: string[] = [];
  for (const line of lines) {
    const p = byId.get(line.productId);
    if (!p) throw new Error("An item in the intake no longer exists. Nothing was added.");
    const price = line.priceCents ?? p.priceCents;
    if (price === p.priceCents) {
      targets.push(p.id);
      continue;
    }
    const platform = parseDetails(p.details).platform ?? null;
    const key = [p.category, p.name.toLowerCase(), platform?.toLowerCase(), p.condition?.toLowerCase(), price].join("|");
    let id = planned.get(key);
    if (!id) {
      const [twin] = await d
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            live(ws),
            ne(products.id, p.id),
            sql`lower(${products.name}) = lower(${p.name})`,
            sql`${products.category} is not distinct from ${p.category}`,
            sql`lower(${products.condition}) is not distinct from lower(${p.condition})`,
            sql`lower(${platformExpr}) is not distinct from lower(${platform})`,
            eq(products.priceCents, price),
          ),
        )
        .limit(1);
      id = twin?.id;
      if (!id) {
        id = uuidv7();
        const { id: _id, sku: _sku, createdAt: _c, updatedAt: _u, deletedAt: _d, ...copy } = p;
        void [_id, _sku, _c, _u, _d];
        creates.push({ ...copy, id, sku: await mintSku(ws, settings, p.category), priceCents: price });
      }
      planned.set(key, id);
    }
    targets.push(id);
  }

  await batch([
    ...(creates.length ? [d.insert(products).values(creates)] : []),
    ...creates.map((c) => d.insert(auditLog).values(auditRow(actorOf(ctx), "product", c.id!, "created", undefined, { sku: c.sku, name: c.name, priceCents: c.priceCents, from: "intake" }))),
    d.insert(stockMovements).values(lines.map((l, i) => ({ workspaceId: ws, productId: targets[i]!, delta: l.quantity, reason: "receive" as const, note: "Scan station intake", createdByUserId: ctx.userId }))),
    d.insert(auditLog).values(auditRow(actorOf(ctx), "inventory", ws, "intake_received", undefined, { lines: lines.map((l, i) => ({ productId: targets[i], quantity: l.quantity })) })),
  ]);
  requestEbaySync(ws);
  return loadMatches(ctx, targets);
}

const newItemInput = z.object({
  name: z.string().trim().min(1, "Enter the title").max(120),
  category: z.string().trim().max(30).optional(),
  platformBrand: z.string().trim().max(60).optional(),
  platform: z.string().trim().max(60).optional(),
  brand: z.string().trim().max(60).optional(),
  marketValueCents: cents,
  quantity: z.coerce.number().int().min(1, "Enter how many").max(999),
  condition: z.string().trim().max(30).optional().transform((v) => v || null),
  upc: z.string().trim().max(20).optional(),
});

/** Adds an item that is not in stock yet, with a freshly minted SKU. */
export async function createItem(ctx: Ctx, raw: unknown): Promise<InventoryMatch> {
  requireManager(ctx);
  const v = newItemInput.parse(raw);
  const settings = ctx.workspace.settings.inventory;
  const category = categoryFor(settings, v.category).key;
  const ws = ctx.workspace.id;
  const d = db();
  const details = parseDetails({ platformBrand: v.platformBrand, platform: v.platform, brand: v.brand });
  const id = uuidv7();
  const values = {
    id,
    workspaceId: ws,
    sku: await mintSku(ws, settings, category),
    name: v.name,
    priceCents: v.marketValueCents,
    marketValueCents: v.marketValueCents,
    category,
    condition: v.condition,
    details,
    upc: v.upc && looksLikeUpc(v.upc) ? v.upc : null,
  };
  await batch([
    d.insert(products).values(values),
    d.insert(stockMovements).values({ workspaceId: ws, productId: id, delta: v.quantity, reason: "receive", note: "Scan station new item", createdByUserId: ctx.userId }),
    d.insert(auditLog).values(auditRow(actorOf(ctx), "product", id, "created", undefined, { ...values, startingStock: v.quantity })),
  ]);
  requestEbaySync(ws);
  const [m] = await loadMatches(ctx, [id]);
  return m!;
}

const linkInput = z.object({ productId: z.uuid(), upc: z.string().trim().refine(looksLikeUpc, "That is not a retail UPC") });

/**
 * Saves a scanned box barcode on an item so the next scan finds it. Other conditions of the same title share the
 * box, so they get it too unless they already have one. Returns everything now carrying the UPC.
 */
export async function linkUpc(ctx: Ctx, raw: unknown): Promise<InventoryMatch[]> {
  requireManager(ctx);
  const v = linkInput.parse(raw);
  const d = db();
  const ws = ctx.workspace.id;
  const [p] = await d.select().from(products).where(and(live(ws), eq(products.id, v.productId)));
  if (!p) throw new Error("That item was not found.");
  const platform = parseDetails(p.details).platform ?? null;
  await batch([
    d.update(products).set({ upc: v.upc }).where(eq(products.id, p.id)),
    d
      .update(products)
      .set({ upc: v.upc })
      .where(and(live(ws), ne(products.id, p.id), isNull(products.upc), sql`lower(${products.name}) = lower(${p.name})`, sql`${products.category} is not distinct from ${p.category}`, sql`lower(${platformExpr}) is not distinct from lower(${platform})`)),
    d.insert(auditLog).values(auditRow(actorOf(ctx), "product", p.id, "upc_linked", { upc: p.upc }, { upc: v.upc })),
  ]);
  return lookupInventory(ctx, { code: v.upc });
}
